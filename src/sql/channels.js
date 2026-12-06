const db = require("./db");
const { tableNames } = require('./tables');
const Logger = require('./../logger/Logger');
const logger = new Logger();

/*
 * Exemple d'objet salon renvoyé par le RPC (object_detail_level = 1) :
 * {
 *     name: '#otaku',
 *     creation_time: '2025-10-24T10:38:01.000Z',
 *     num_users: 4,
 *     topic: '\x0310Bienvenue dans le salon #Otaku.',
 *     topic_set_by: 'Lucide2',
 *     topic_set_at: '2025-10-26T05:08:02.000Z',
 *     modes: 'nrtCPRTV'
 * }
 */
const COLUMNS = ['name', 'creation_time', 'num_users', 'topic', 'topic_set_by', 'topic_set_at', 'modes'];
const BATCH_SIZE = 500;

/** Les noms de salons IRC ne sont pas sensibles à la casse. */
const key = name => String(name).toLowerCase();

function toRow(channel) {
    return [
        channel.name,
        channel.creation_time ?? null,
        Math.max(0, parseInt(channel.num_users, 10) || 0),
        channel.topic ?? null,
        channel.topic_set_by ?? null,
        channel.topic_set_at ?? null,
        channel.modes ?? null
    ];
}

function pick(channel) {
    const out = {};
    for (const column of COLUMNS) out[column] = channel[column];
    return out;
}

module.exports = class UnrealIRCdChannels {
    constructor(rpc) {
        this.rpc = rpc;
        this.channels = new Map(); // clé : nom en minuscules
        this.table = tableNames().channels;
        this.columnsSql = COLUMNS.map(c => `\`${c}\``).join(', ');
        this.updateSql = COLUMNS.filter(c => c !== 'name')
            .map(c => `\`${c}\` = VALUES(\`${c}\`)`)
            .join(', ');
    }

    /* =========================
       SYNCHRO COMPLÈTE
    ========================= */

    /**
     * Recharge tous les salons depuis le RPC et remplace le contenu de la table
     * dans UNE transaction : les lecteurs (site web...) ne voient jamais une
     * table vide ou à moitié remplie.
     */
    async fullSync() {
        const list = (await this.rpc.listChannels(1)) || [];

        this.channels = new Map();
        for (const channel of list) {
            if (channel && channel.name) this.channels.set(key(channel.name), pick(channel));
        }

        const rows = Array.from(this.channels.values(), toRow);

        await db.withTransaction(async (conn) => {
            await conn.query(`DELETE FROM \`${this.table}\``);
            for (let i = 0; i < rows.length; i += BATCH_SIZE) {
                await conn.query(
                    `INSERT INTO \`${this.table}\` (${this.columnsSql}) VALUES ?`,
                    [rows.slice(i, i + BATCH_SIZE)]
                );
            }
        });

        logger.debug(`[SYNC] ${this.table} : ${rows.length} salons`);
    }

    /* =========================
       ÉVÉNEMENTS EN DIRECT
    ========================= */

    /**
     * Un utilisateur rejoint un salon.
     * @param {object} channelData  data.channel de l'événement JSON (num_users = après le JOIN)
     */
    async onJoin(channelData) {
        const k = key(channelData.name);
        const numUsers = parseInt(channelData.num_users, 10) || 1;
        let channel = this.channels.get(k);

        if (!channel) {
            // Nouveau salon (ou salon inconnu) : on récupère ses infos via le RPC
            let details = null;
            try {
                details = await this.rpc.getChannel(channelData.name, 1);
            } catch (err) {
                logger.debug(`getChannel(${channelData.name}) a échoué : ${err.message}`);
            }
            channel = pick({ ...channelData, ...(details || {}) });
            this.channels.set(k, channel);
        }

        channel.num_users = numUsers;
        await this.upsert(channel);
        logger.debug(`   +Le salon \x1b[33m${channel.name}\x1b[0m a maintenant \x1b[33m${numUsers}\x1b[0m utilisateurs`);
    }

    /**
     * Un utilisateur quitte un salon (PART ou KICK).
     * @param {object} channelData  data.channel de l'événement JSON (num_users = avant le départ)
     */
    async onLeave(channelData) {
        const remaining = (parseInt(channelData.num_users, 10) || 1) - 1;
        await this.setCount(channelData.name, remaining);
    }

    /**
     * Un utilisateur se déconnecte : on décrémente chacun de ses salons.
     * @param {Array<string|object>} channelNames
     */
    async onQuit(channelNames) {
        for (const item of channelNames || []) {
            const name = item?.name ?? item;
            if (!name) continue;
            const channel = this.channels.get(key(name));
            if (!channel) continue;
            await this.setCount(channel.name, (channel.num_users || 1) - 1);
        }
    }

    /* =========================
       OUTILS
    ========================= */

    async setCount(name, numUsers) {
        const k = key(name);
        const channel = this.channels.get(k);

        if (numUsers <= 0) {
            // Salon vide : il n'existe plus côté IRC (sauf +P, resynchronisé ensuite)
            this.channels.delete(k);
            await db.execute(`DELETE FROM \`${this.table}\` WHERE \`name\` = ?`, [name]);
            logger.debug(`   -Le salon \x1b[33m${name}\x1b[0m est vide, supprimé`);
            return;
        }

        if (channel) channel.num_users = numUsers;
        await db.execute(
            `UPDATE \`${this.table}\` SET \`num_users\` = ? WHERE \`name\` = ?`,
            [numUsers, name]
        );
        logger.debug(`   -Le salon \x1b[33m${name}\x1b[0m a maintenant \x1b[33m${numUsers}\x1b[0m utilisateurs`);
    }

    async upsert(channel) {
        await db.execute(
            `INSERT INTO \`${this.table}\` (${this.columnsSql})
             VALUES (${COLUMNS.map(() => '?').join(', ')})
             ON DUPLICATE KEY UPDATE ${this.updateSql}`,
            toRow(channel)
        );
    }

    getChannel(name) {
        return this.channels.get(key(name));
    }

    countChannel(name) {
        return this.getChannel(name)?.num_users;
    }
};
