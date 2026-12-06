const config = require('./../../config');
const db = require("./db");

module.exports = { createTables, tableNames };

function tableNames() {
    const prefix = config.mysql.table_prefix;
    return {
        users: prefix + 'users',
        channels: prefix + 'channels',
        topCountries: prefix + 'top_countries'
    };
}

/**
 * Crée les tables et la vue.
 *
 * @param {object}  options
 * @param {boolean} options.reset  true au démarrage : les tables sont supprimées
 *                                 puis recréées (le contenu est de toute façon
 *                                 resynchronisé depuis le RPC). false après une
 *                                 coupure MySQL : on crée seulement ce qui manque.
 */
async function createTables({ reset = false } = {}) {
    const t = tableNames();

    if (reset) {
        await db.query(`DROP TABLE IF EXISTS \`${t.users}\``);
        await db.query(`DROP TABLE IF EXISTS \`${t.channels}\``);
    }

    await db.query(`
        CREATE TABLE IF NOT EXISTS \`${t.users}\` (
            \`id_user\` VARCHAR(255) NOT NULL,
            \`name\` VARCHAR(255) NOT NULL,
            \`username\` VARCHAR(255) NOT NULL,
            \`realname\` VARCHAR(255) NOT NULL,
            \`vhost\` VARCHAR(255) NOT NULL,
            \`account\` VARCHAR(255) NOT NULL,
            \`reputation\` INT UNSIGNED NOT NULL DEFAULT 0,
            \`hostname\` VARCHAR(255) NOT NULL,
            \`ip\` VARCHAR(45) NOT NULL,
            \`country_code\` CHAR(2) NOT NULL,
            \`asn\` VARCHAR(10) NOT NULL,
            \`asname\` VARCHAR(255) NOT NULL,
            \`connected_since\` DATETIME NOT NULL,
            \`idle_since\` DATETIME NOT NULL,
            \`idle\` INT UNSIGNED NOT NULL DEFAULT 0,
            \`modes\` VARCHAR(255) NOT NULL,
            \`channels\` TEXT NOT NULL,
            \`security_groups\` TEXT NOT NULL,
            \`away_reason\` TEXT NOT NULL,
            \`away_since\` TEXT NOT NULL,
            PRIMARY KEY (\`id_user\`),
            UNIQUE KEY \`unique_name\` (\`name\`),
            KEY \`idx_country\` (\`country_code\`)
        )
        ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        COLLATE=utf8mb4_general_ci
    `);

    /*
     * Schéma FIXE pour les salons (auparavant généré dynamiquement en TEXT) :
     * - num_users est un entier → tri correct ("10" > "9")
     * - name est UNIQUE → les ON DUPLICATE KEY UPDATE fonctionnent
     * Les colonnes ont les mêmes noms qu'avant, les requêtes existantes
     * côté site restent valables.
     */
    await db.query(`
        CREATE TABLE IF NOT EXISTS \`${t.channels}\` (
            \`id\` INT UNSIGNED NOT NULL AUTO_INCREMENT,
            \`name\` VARCHAR(255) NOT NULL,
            \`creation_time\` VARCHAR(32) NULL,
            \`num_users\` INT UNSIGNED NOT NULL DEFAULT 0,
            \`topic\` TEXT NULL,
            \`topic_set_by\` VARCHAR(255) NULL,
            \`topic_set_at\` VARCHAR(32) NULL,
            \`modes\` VARCHAR(255) NULL,
            \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (\`id\`),
            UNIQUE KEY \`unique_name\` (\`name\`),
            KEY \`idx_num_users\` (\`num_users\`)
        )
        ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        COLLATE=utf8mb4_general_ci
    `);

    /*
     * top_countries devient une VUE : toujours à jour, aucun recalcul.
     * Si une ancienne TABLE du même nom existe, on la supprime d'abord.
     */
    const [rows] = await db.execute(
        `SELECT TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
        [t.topCountries]
    );
    if (rows.length && rows[0].TABLE_TYPE !== 'VIEW') {
        await db.query(`DROP TABLE \`${t.topCountries}\``);
    }

    await db.query(`
        CREATE OR REPLACE VIEW \`${t.topCountries}\` AS
        SELECT \`country_code\`, CAST(COUNT(*) AS UNSIGNED) AS \`users\`
        FROM \`${t.users}\`
        WHERE \`country_code\` <> ''
        GROUP BY \`country_code\`
    `);

    return true;
}
