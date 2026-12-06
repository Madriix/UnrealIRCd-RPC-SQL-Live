const path = require('path');

try {
    require.resolve(path.join(__dirname, 'config.js'));
} catch (err) {
    console.error("You need to configure the config.example.js file and rename it to config.js.");
    process.exit(1);
}

const IRCBot = require('./src/ircbot/bot.js');
const Logger = require('./src/logger/Logger');
const logger = new Logger();

const bot = new IRCBot();

bot.start().catch((err) => {
    logger.error(`Démarrage impossible : ${err.stack || err.message}`);
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    logger.error(`Promesse rejetée non gérée : ${reason?.stack || reason}`);
});

/*
 * Une exception non gérée laisse le programme dans un état inconnu :
 * on la journalise puis on quitte. Utilisez pm2, systemd ou docker
 * (restart=always) pour un redémarrage automatique.
 */
process.on('uncaughtException', (err, origin) => {
    logger.error(`${new Date().toLocaleString()} # Erreur fatale (${origin}) : ${err.stack}`);
    process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        logger.info(`${signal} reçu, arrêt...`);
        bot.disconnect();
        setTimeout(() => process.exit(0), 500);
    });
}
