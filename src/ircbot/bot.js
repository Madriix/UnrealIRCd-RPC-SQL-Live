const config = require('./../../config');
const IRC = require('irc-framework');
const IrcEventHandler = require('./../rpc/IrcEventHandler.js');
const Trivia = require('./../trivia/Trivia');
const db = require('./../sql/db');
const { createTables } = require('./../sql/tables');
const Logger = require('./../logger/Logger');
const logger = new Logger();

class IRCBot {
    constructor() {
        this.config = { ...config };
        this.bot = null;
        this.IrcEventHandler = new IrcEventHandler();
        this.trivia = null;
    }

    /** Middleware irc-framework : transmet les NOTICE serveur portant le tag json-log. */
    jsonLogMiddleware() {
        const handler = this.IrcEventHandler;
        return function (client, raw_events, parsed_events) {
            client.requestCap('unrealircd.org/json-log');
            parsed_events.use((command, event, client, next) => {
                if (event.type === 'notice' && event.from_server) {
                    handler.sendJson(event);
                }
                next();
            });
        };
    }

    /**
     * Démarrage : attend MySQL (en réessayant si besoin), prépare les tables,
     * puis se connecte à IRC.
     */
    async start() {
        logger.info('Attente de MySQL...');
        await db.waitOnline();
        await createTables({ reset: true });
        this.connect();
    }

    connect() {
        this.bot = new IRC.Client();
        this.IrcEventHandler.setBot(this);
        this.bot.use(this.jsonLogMiddleware());

        if (config.trivia?.enable) {
            this.trivia = new Trivia(this);
        }

        this.setupEventListeners();
        this.bot.connect({ ...this.config.ircbot });
    }

    setupEventListeners() {
        this.bot.on('registered', this.handleRegistered.bind(this));
        this.bot.on('close', () => logger.info('Connexion IRC fermée'));
        this.bot.on('reconnecting', () => logger.info('Reconnexion IRC...'));

        if (this.trivia) {
            this.bot.on('message', this.handleMessage.bind(this));
            if (config.trivia.welcome_message_on_join) {
                this.bot.on('join', this.handleJoin.bind(this));
            }
        }
    }

    handleRegistered() {
        const nick = this.bot.user.nick;
        logger.info(`Connecté à ${this.config.ircbot.host} en tant que ${nick} !`);

        const oper = this.config.ircbot?.oper;
        if (oper?.login && oper?.password) {
            this.bot.raw(`OPER ${oper.login} ${oper.password}`);
            if (oper.snomasks) this.bot.raw(`MODE ${nick} +s ${oper.snomasks}`);
        }

        for (const channel of String(this.config.ircbot.channels || '').split(',')) {
            if (channel.trim()) this.joinChannel(channel.trim());
        }

        // Synchro complète à chaque (re)connexion : les événements manqués sont rattrapés.
        // startSync() remplace l'ancien timer, il n'y en a jamais plusieurs.
        this.IrcEventHandler.startSync();
    }

    isTriviaChannel(channel) {
        return typeof channel === 'string'
            && config.trivia.channel.toLowerCase() === channel.toLowerCase();
    }

    handleMessage(event) {
        if (event.type !== 'privmsg') return;
        if (this.isTriviaChannel(event.target)) {
            this.trivia.messageHandle(event);
        }
    }

    handleJoin(event) {
        if (event.nick === this.bot.user.nick) return;
        if (this.isTriviaChannel(event.channel)) {
            this.trivia.joinHandle(event);
        }
    }

    joinChannel(channel) {
        if (this.bot) {
            logger.info(`Entrée dans ${channel}`);
            this.bot.join(channel);
        }
    }

    disconnect() {
        if (this.bot) {
            logger.info('Déconnexion...');
            this.IrcEventHandler.stopSync();
            this.bot.quit();
            this.bot = null;
        }
    }

    isConnected() {
        return this.bot !== null;
    }
}

module.exports = IRCBot;
