const config = require('./../../config');
const mysql = require('mysql2/promise');
const EventEmitter = require('events');
const Logger = require('./../logger/Logger');
const logger = new Logger();

/*
 * Pool MySQL/MariaDB + surveillance de la disponibilité.
 *
 * - Le pool se reconnecte tout seul ; un ping régulier détecte les coupures
 *   et émet 'down' / 'up' sur db.events.
 * - Au démarrage, si MySQL n'est pas joignable, on réessaie indéfiniment
 *   (waitOnline() se résout dès que la base répond).
 * - withTransaction() garantit que toutes les requêtes d'une transaction
 *   passent par la MÊME connexion (indispensable avec un pool).
 */

const dbEvents = new EventEmitter();

const FATAL_CODES = new Set([
    'ECONNREFUSED',
    'PROTOCOL_CONNECTION_LOST',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'ECONNRESET',
    'ER_SERVER_SHUTDOWN'
]);

const pool = mysql.createPool({
    host: config.mysql.host,
    port: config.mysql.port || 3306,
    user: config.mysql.user,
    password: config.mysql.password,
    database: config.mysql.database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    charset: 'utf8mb4'
});

let online = false;
let everOnline = false;
let pingTimer = null;

function setOnline(value, err) {
    if (value === online) return;
    online = value;
    if (value) {
        logger.info(everOnline ? 'MySQL reconnecté' : '✅ Connexion MySQL établie');
        everOnline = true;
        dbEvents.emit('up');
    } else {
        logger.error(`MySQL indisponible : ${err ? err.message : 'inconnu'}`);
        dbEvents.emit('down', err || new Error('MySQL indisponible'));
    }
}

async function check() {
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.ping();
        setOnline(true);
    } catch (err) {
        if (!everOnline && !online) {
            logger.error(`Connexion MySQL à ${config.mysql.host}:${config.mysql.port || 3306} impossible (${err.message}), nouvelle tentative dans 10 s...`);
        }
        setOnline(false, err);
    } finally {
        if (connection) connection.release();
    }
}

function startPing(intervalMs = 10000) {
    if (pingTimer) return;
    check();
    pingTimer = setInterval(check, intervalMs);
}

function stopPing() {
    clearInterval(pingTimer);
    pingTimer = null;
}

/** Se résout dès que MySQL répond. */
function waitOnline() {
    startPing();
    if (online) return Promise.resolve();
    return new Promise(resolve => dbEvents.once('up', resolve));
}

function handleMysqlError(err) {
    if (err && FATAL_CODES.has(err.code)) {
        setOnline(false, err);
    }
}

function assertOnline() {
    if (!online) throw new Error('MySQL non disponible');
}

/** Requête préparée : pour du SQL au texte FIXE. */
async function execute(sql, values) {
    assertOnline();
    try {
        return await pool.execute(sql, values);
    } catch (err) {
        handleMysqlError(err);
        throw err;
    }
}

/** Requête classique : pour le SQL dynamique (insertions en lot, DDL...). */
async function query(sql, values) {
    assertOnline();
    try {
        return await pool.query(sql, values);
    } catch (err) {
        handleMysqlError(err);
        throw err;
    }
}

/**
 * Exécute fn(connection) dans une transaction, sur une seule connexion.
 * COMMIT si fn réussit, ROLLBACK sinon.
 */
async function withTransaction(fn) {
    assertOnline();
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        try {
            const result = await fn(connection);
            await connection.commit();
            return result;
        } catch (err) {
            try { await connection.rollback(); } catch (_) { /* connexion perdue */ }
            throw err;
        }
    } catch (err) {
        handleMysqlError(err);
        throw err;
    } finally {
        if (connection) connection.release();
    }
}

module.exports = {
    execute,
    query,
    withTransaction,
    waitOnline,
    isOnline: () => online,
    events: dbEvents,
    startPing,
    stopPing,
    pool
};
