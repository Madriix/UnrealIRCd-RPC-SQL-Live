const config = require('./../../config');
const winston = require('winston');
const util = require('util');

/*
 * Un seul logger winston partagé par tous les modules.
 * - config.debug = true  : niveau 'debug', avec couleurs et niveau affiché
 * - config.debug = false : niveau 'info' (les messages normaux restent visibles)
 * Les méthodes acceptent plusieurs arguments, comme console.log.
 */
let shared = null;

function createWinston() {
    const format = config.debug
        ? winston.format.combine(
            winston.format.colorize(),
            winston.format.printf(({ level, message }) => `${level}: ${message}`)
        )
        : winston.format.printf(({ message }) => message);

    return winston.createLogger({
        level: config.debug ? 'debug' : 'info',
        format,
        transports: [new winston.transports.Console()]
    });
}

class Logger {
    constructor() {
        if (!shared) shared = createWinston();
        this.logger = shared;
    }

    debug(...args) {
        this.logger.debug(util.format(...args));
    }

    info(...args) {
        this.logger.info(util.format(...args));
    }

    warn(...args) {
        this.logger.warn(util.format(...args));
    }

    error(...args) {
        this.logger.error(util.format(...args));
    }
}

module.exports = Logger;
