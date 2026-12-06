const config = require('./../../config');
const { UnrealIRCdRpc, unrealircdRpc } = require('unrealircd-rpc-node');
const PQueue = require('p-queue').default;
const db = require("./../sql/db");
const UnrealIRCdChannels = require('./../sql/channels');
const { createTables, tableNames } = require('./../sql/tables');
const Logger = require('./../logger/Logger');
const logger = new Logger();

const USER_COLUMNS = [
    'id_user', 'name', 'username', 'realname', 'vhost', 'account', 'reputation',
    'hostname', 'ip', 'country_code', 'asn', 'asname', 'connected_since',
    'idle_since', 'idle', 'modes', 'channels', 'security_groups',
    'away_reason', 'away_since'
];

/* Colonnes mises à jour lors des événements en direct (connect/join/part/kick) :
 * les objets "client" des événements JSON sont moins détaillés que listUsers(4),
 * le reste est rafraîchi par la synchro complète. */
const LIVE_UPDATE_COLUMNS = ['name', 'channels', 'idle', 'country_code'];

const BATCH_SIZE = 500;

/** Date ISO du RPC → 'YYYY-MM-DD HH:MM:SS' (UTC), accepté par MySQL et MariaDB. */
function toSqlDate(value, fallback = new Date()) {
    const d = value ? new Date(value) : fallback;
    const date = isNaN(d.getTime()) ? fallback : d;
    return date.toISOString().slice(0, 19).replace('T', ' ');
}

class IrcEventHandler {

    constructor() {
        UnrealIRCdRpc.address = config.rpc.address;
        this.rpc = unrealircdRpc;
        this.channels = new UnrealIRCdChannels(this.rpc);
        this.usersTable = tableNames().users;
        this.usersCount = 0;
        this.bot = null;

        this.running = true;     // false pendant une coupure MySQL
        this.wasDown = false;
        this.syncTimer = null;
        this.syncPending = false;

        // File d'attente unique → les opérations SQL s'exécutent dans l'ordre des événements
        this.queue = new PQueue({ concurrency: 1 });

        db.events.on('down', () => {
            this.wasDown = true;
            this.running = false;
            this.queue.clear();
        });

        db.events.on('up', () => {
            if (!this.wasDown) return;
            this.wasDown = false;
            this.reboot().catch(err => logger.error(`Redémarrage après coupure MySQL impossible : ${err.message}`));
        });
    }

    /** Après une coupure MySQL : on recrée ce qui manque et on resynchronise tout. */
    async reboot() {
        logger.info('MySQL prêt, reprise de la synchronisation...');
        await createTables({ reset: false });
        this.running = true;
        this.startSync();
    }

    setBot(bot) {
        this.bot = bot;
    }

    /* -------------------------------------------------- */
    /* Utils                                              */
    /* -------------------------------------------------- */

    mapUser(user) {
        const connected = user.connected_since ? new Date(user.connected_since) : null;
        const idleSince = user.idle_since ? new Date(user.idle_since) : null;
        const idle = connected && idleSince && !isNaN(connected) && !isNaN(idleSince)
            ? Math.max(0, Math.floor((idleSince - connected) / 1000))
            : 0;
        const connectedSql = toSqlDate(user.connected_since);

        return [
            user.id || '',
            user.name || '',
            user.user?.username || '',
            user.user?.realname || '',
            user.user?.vhost || '',
            user.user?.account || '',
            user.user?.reputation || 0,
            user.hostname || '',
            user.ip || '',
            user.geoip?.country_code || '',
            user.geoip?.asn || '',
            user.geoip?.asname || '',
            connectedSql,
            user.idle_since ? toSqlDate(user.idle_since) : connectedSql,
            idle,
            user.user?.modes || '',
            (user.user?.channels || []).map(c => c?.name ?? c).join(','),
            user.user?.['security-groups']
                ? Object.values(user.user['security-groups']).join(',')
                : '',
            user.user?.away_reason || '',
            user.user?.away_since || ''
        ];
    }

    enqueue(label, fn) {
        return this.queue.add(fn).catch(err => {
            logger.error(`[${label}] ${err.message}`);
        });
    }

    /* -------------------------------------------------- */
    /* Synchro périodique                                 */
    /* -------------------------------------------------- */

    /**
     * Lance une synchro immédiate puis toutes les saveInterval secondes.
     * Peut être appelée plusieurs fois (reconnexion IRC, retour de MySQL) :
     * l'ancien timer est toujours annulé, il n'y en a jamais qu'un seul.
     */
    startSync() {
        clearInterval(this.syncTimer);
        this.scheduleFullSync();
        this.syncTimer = setInterval(() => this.scheduleFullSync(), config.mysql.saveInterval * 1000);
    }

    stopSync() {
        clearInterval(this.syncTimer);
        this.syncTimer = null;
    }

    scheduleFullSync() {
        if (this.syncPending || !this.running) return; // une synchro est déjà en attente
        this.syncPending = true;
        this.enqueue('SYNC', async () => {
            this.syncPending = false;
            if (!this.running) return;
            await this.channels.fullSync();
            await this.syncUsers();
        });
    }

    /**
     * Remplace le contenu de la table users par la liste RPC, dans UNE transaction :
     * - les utilisateurs partis pendant une coupure disparaissent ;
     * - les lecteurs ne voient jamais la table vide ;
     * - insertion par lots (pas de limite de 65 535 paramètres).
     */
    async syncUsers() {
        const users = (await this.rpc.listUsers(4)) || [];
        this.usersCount = users.length;

        const rows = users.map(u => this.mapUser(u));
        const columns = USER_COLUMNS.map(c => `\`${c}\``).join(', ');

        await db.withTransaction(async (conn) => {
            await conn.query(`DELETE FROM \`${this.usersTable}\``);
            for (let i = 0; i < rows.length; i += BATCH_SIZE) {
                await conn.query(
                    `INSERT INTO \`${this.usersTable}\` (${columns}) VALUES ?`,
                    [rows.slice(i, i + BATCH_SIZE)]
                );
            }
        });

        logger.info(`[SYNC] ${this.usersCount} utilisateurs, ${this.channels.channels.size} salons`);
    }

    /* -------------------------------------------------- */
    /* Événements JSON d'IRC                              */
    /* -------------------------------------------------- */

    /** Ne rejette jamais : toutes les erreurs sont journalisées. */
    sendJson(event) {
        const raw = event?.tags?.['unrealircd.org/json-log'];
        if (!raw || !this.running) return;

        let data;
        try {
            data = JSON.parse(raw);
        } catch (err) {
            logger.debug(`JSON invalide ignoré : ${err.message}`);
            return;
        }
        if (!data?.client) return;

        switch (data.event_id) {
            case 'LOCAL_CLIENT_CONNECT':
            case 'REMOTE_CLIENT_CONNECT':
                return this.enqueue('connect', () => this.clientConnect(data));

            case 'LOCAL_CLIENT_DISCONNECT':
            case 'REMOTE_CLIENT_DISCONNECT':
                return this.enqueue('disconnect', () => this.clientDisconnect(data));

            case 'LOCAL_NICK_CHANGE':
            case 'REMOTE_NICK_CHANGE':
                return this.enqueue('nick', () => this.nickChange(data, data.new_nick, 'Nick change'));

            case 'FORCED_NICK_CHANGE':
                return this.enqueue('nick', () => this.nickChange(data, data.new_nick_name, 'Forced nick change'));

            case 'LOCAL_CLIENT_JOIN':
            case 'REMOTE_CLIENT_JOIN':
                return this.enqueue('join', () => this.clientJoin(data));

            case 'LOCAL_CLIENT_PART':
            case 'REMOTE_CLIENT_PART':
                return this.enqueue('part', () => this.clientLeave(data, 'has left'));

            case 'LOCAL_CLIENT_KICK':
            case 'REMOTE_CLIENT_KICK':
                return this.enqueue('kick', () => this.clientLeave(data, 'was kicked from'));

            default:
                return;
        }
    }

    /* -------------------------------------------------- */
    /* Opérations SQL incrémentales                       */
    /* -------------------------------------------------- */

    async upsertUser(client) {
        const row = this.mapUser(client);

        // Une ancienne ligne avec le même pseudo (déconnexion manquée) bloquerait la clé unique
        if (client.id) {
            await db.execute(
                `DELETE FROM \`${this.usersTable}\` WHERE \`name\` = ? AND \`id_user\` <> ?`,
                [row[1], row[0]]
            );
        }

        await db.execute(
            `INSERT INTO \`${this.usersTable}\` (${USER_COLUMNS.map(c => `\`${c}\``).join(', ')})
             VALUES (${USER_COLUMNS.map(() => '?').join(', ')})
             ON DUPLICATE KEY UPDATE ${LIVE_UPDATE_COLUMNS.map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ')}`,
            row
        );
    }

    async clientConnect(data) {
        const c = data.client;
        this.usersCount++;
        logger.debug(`\x1b[32m[Connect] ${c.name}!${c.user?.username}@${c.ip} has connected\x1b[0m. User count: \x1b[33m${this.usersCount}\x1b[0m`);
        await this.upsertUser(c);
    }

    async clientDisconnect(data) {
        const c = data.client;
        this.usersCount = Math.max(0, this.usersCount - 1);
        logger.debug(`\x1b[31m[Disconnect] ${c.name}!${c.user?.username}@${c.ip} has disconnected\x1b[0m. User count: \x1b[33m${this.usersCount}\x1b[0m`);

        if (c.id) {
            await db.execute(`DELETE FROM \`${this.usersTable}\` WHERE \`id_user\` = ?`, [c.id]);
        } else {
            await db.execute(`DELETE FROM \`${this.usersTable}\` WHERE \`name\` = ?`, [c.name]);
        }

        await this.channels.onQuit(c.user?.channels);
    }

    async clientJoin(data) {
        await this.upsertUser(data.client);
        if (data.channel?.name) {
            logger.debug(`\x1b[33m${data.client.name}\x1b[0m has joined \x1b[33m${data.channel.name}\x1b[0m`);
            await this.channels.onJoin(data.channel);
        }
    }

    async clientLeave(data, verb) {
        await this.upsertUser(data.client);
        if (data.channel?.name) {
            logger.debug(`\x1b[33m${data.client.name}\x1b[0m ${verb} \x1b[33m${data.channel.name}\x1b[0m`);
            await this.channels.onLeave(data.channel);
        }
    }

    async nickChange(data, newNick, label) {
        const c = data.client;
        if (!newNick) return;
        logger.debug(`\x1b[32m[${label}] ${c.name} → ${newNick}\x1b[0m`);

        if (c.id) {
            await db.execute(
                `DELETE FROM \`${this.usersTable}\` WHERE \`name\` = ? AND \`id_user\` <> ?`,
                [newNick, c.id]
            );
            await db.execute(
                `UPDATE \`${this.usersTable}\` SET \`name\` = ? WHERE \`id_user\` = ?`,
                [newNick, c.id]
            );
        } else {
            await db.execute(
                `UPDATE \`${this.usersTable}\` SET \`name\` = ? WHERE \`name\` = ?`,
                [newNick, c.name]
            );
        }
    }
}

module.exports = IrcEventHandler;
