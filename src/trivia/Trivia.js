const config = require('./../../config');

// ============================================================================
// GAMESBOT - IRC TRIVIA BOT
// ============================================================================

/**
 * GamesBot - IRC Trivia Bot
 * Provides interactive trivia games in channels
 */

class Trivia {
    constructor(instance) {
        this.GAMES_BOT_NICK = config.ircbot.nick;
        this.GAMES_PREFIX = "!";
        // Trivia database
        this.triviaQuestions = [
            { question: "What is the capital of France?", answer: "Paris", category: "Geography" },
            { question: "Who wrote 'Romeo and Juliet'?", answer: "Shakespeare", category: "Literature" },
            { question: "What is the largest planet in our solar system?", answer: "Jupiter", category: "Science" },
            { question: "In what year did World War II end?", answer: "1945", category: "History" },
            { question: "What is the chemical symbol for gold?", answer: "Au", category: "Science" },
            { question: "Who painted the Mona Lisa?", answer: "Leonardo da Vinci", category: "Art" },
            { question: "What is the smallest prime number?", answer: "2", category: "Math" },
            { question: "What is the capital of Japan?", answer: "Tokyo", category: "Geography" },
            { question: "Who invented the telephone?", answer: "Alexander Graham Bell", category: "History" },
            { question: "What is the speed of light in km/s?", answer: "299792", category: "Science" },
            { question: "How many continents are there?", answer: "7", category: "Geography" },
            { question: "What is the largest ocean on Earth?", answer: "Pacific", category: "Geography" },
            { question: "Who wrote '1984'?", answer: "George Orwell", category: "Literature" },
            { question: "What is the square root of 144?", answer: "12", category: "Math" },
            { question: "What year did the Titanic sink?", answer: "1912", category: "History" },
            { question: "What is the chemical formula for water?", answer: "H2O", category: "Science" },
            { question: "Who was the first president of the United States?", answer: "George Washington", category: "History" },
            { question: "What is the boiling point of water in Celsius?", answer: "100", category: "Science" },
            { question: "How many sides does a hexagon have?", answer: "6", category: "Math" },
            { question: "What is the largest mammal on Earth?", answer: "Blue Whale", category: "Science" },
            { question: "In which city is the Eiffel Tower located?", answer: "Paris", category: "Geography" },
            { question: "What does CPU stand for?", answer: "Central Processing Unit", category: "Technology" },
            { question: "Who discovered penicillin?", answer: "Alexander Fleming", category: "Science" },
            { question: "What is the currency of Japan?", answer: "Yen", category: "Geography" },
            { question: "How many planets are in our solar system?", answer: "8", category: "Science" },
            { question: "What is the capital of Italy?", answer: "Rome", category: "Geography" },
            { question: "Who wrote 'The Great Gatsby'?", answer: "F. Scott Fitzgerald", category: "Literature" },
            { question: "What is 15 multiplied by 8?", answer: "120", category: "Math" },
            { question: "What is the longest river in the world?", answer: "Nile", category: "Geography" },
            { question: "What does HTML stand for?", answer: "HyperText Markup Language", category: "Technology" }
        ];

        /*
         * Parties actives par salon :
         * { channelName: { question, startTime, answered, autoMode,
         *                  round, totalRounds (-1 = infini),
         *                  timeoutTimer, nextTimer } }
         */
        this.activeTrivia = {};

        // Player scores
        this.playerScores = {}; // { playerName: points }

        this.TRIVIA_TIMEOUT_MS = 45000;   // 45 seconds to answer
        this.NEXT_QUESTION_DELAY = 5000;  // 5 seconds before next question in auto mode
        this.SKIP_AFTER_MS = 20000;       // !skip allowed after 20 seconds

        this.bot = instance.bot;
        this.cleanupTimer = null;

        if (config.trivia.enable) {
            this.init();
        }
    }

    init() {
        // Cleanup old finished trivia sessions periodically
        clearInterval(this.cleanupTimer);
        this.cleanupTimer = setInterval(() => {
            const now = Date.now();
            for (const channelName in this.activeTrivia) {
                const game = this.activeTrivia[channelName];
                if (game.answered && !game.nextTimer && (now - game.startTime > 120000)) {
                    this.endGame(channelName);
                }
            }
        }, 60 * 1000);
    }

    /**
     * Helper function to send GamesBot response to channel
     */
    gamesBotReply(channel, message) {
        this.bot.say(channel, message);
    }

    /**
     * Normalize answer for comparison (lowercase, trim, remove punctuation)
     */
    normalizeAnswer(answer) {
        return String(answer).toLowerCase()
            .trim()
            .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()'"?]/g, '')
            .replace(/\s+/g, ' ');
    }

    /**
     * Check if answer is correct
     */
    checkAnswer(userAnswer, correctAnswer) {
        return this.normalizeAnswer(userAnswer) === this.normalizeAnswer(correctAnswer);
    }

    /** Pick a random question, different from the previous one when possible */
    pickQuestion(previous) {
        const list = this.triviaQuestions;
        let question;
        do {
            question = list[Math.floor(Math.random() * list.length)];
        } while (list.length > 1 && question === previous);
        return question;
    }

    clearTimers(game) {
        if (!game) return;
        clearTimeout(game.timeoutTimer);
        clearTimeout(game.nextTimer);
        game.timeoutTimer = null;
        game.nextTimer = null;
    }

    endGame(channel) {
        this.clearTimers(this.activeTrivia[channel]);
        delete this.activeTrivia[channel];
    }

    /**
     * Start a new trivia game
     */
    startTrivia(channel, rounds) {
        const current = this.activeTrivia[channel];

        // Check if there's already an active question
        if (current && !current.answered) {
            this.gamesBotReply(channel, 'A question is already active! Answer it first or wait for timeout.');
            return;
        }

        // Determine number of rounds (-1 = infinite)
        let totalRounds = -1;
        if (rounds !== undefined && rounds !== null) {
            const n = parseInt(rounds, 10);
            if (isNaN(n) || n < 1) {
                this.gamesBotReply(channel, 'Invalid number of rounds. Using infinite mode.');
            } else {
                totalRounds = n;
            }
        }

        // Replace any previous game (cancels its pending timers)
        this.endGame(channel);
        this.activeTrivia[channel] = {
            question: null,
            startTime: Date.now(),
            answered: true,
            autoMode: true,
            round: 0,
            totalRounds,
            timeoutTimer: null,
            nextTimer: null
        };

        this.askQuestion(channel, true);
    }

    /**
     * Ask the next question of the current game
     */
    askQuestion(channel, first = false) {
        const game = this.activeTrivia[channel];
        if (!game) return;

        this.clearTimers(game);
        game.round++;
        game.question = this.pickQuestion(game.question);
        game.startTime = Date.now();
        game.answered = false;

        const title = first ? 'TRIVIA TIME!' : 'NEXT QUESTION!';
        const roundInfo = game.totalRounds > 0 ? ` Round ${game.round}/${game.totalRounds} -` : '';

        this.gamesBotReply(channel, '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        this.gamesBotReply(channel, `${title}${roundInfo} Category: ${game.question.category}`);
        this.gamesBotReply(channel, 'QUESTION: ' + game.question.question);
        this.gamesBotReply(channel, `You have ${this.TRIVIA_TIMEOUT_MS / 1000} seconds to answer!`);
        if (first && game.autoMode) {
            this.gamesBotReply(channel, `Auto mode: Next question in ${this.NEXT_QUESTION_DELAY / 1000} seconds after answer/timeout`);
        }
        this.gamesBotReply(channel, '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

        game.timeoutTimer = setTimeout(() => this.timeUp(channel), this.TRIVIA_TIMEOUT_MS);
    }

    timeUp(channel) {
        const game = this.activeTrivia[channel];
        if (!game || game.answered) return;
        this.gamesBotReply(channel, 'Time\'s up! The answer was: ' + game.question.answer);
        this.finishQuestion(channel);
    }

    /**
     * Current question is over (answered, timed out or skipped):
     * end the game or schedule the next question.
     */
    finishQuestion(channel) {
        const game = this.activeTrivia[channel];
        if (!game) return;

        game.answered = true;
        this.clearTimers(game);

        if (game.totalRounds > 0 && game.round >= game.totalRounds) {
            this.gamesBotReply(channel, 'Trivia game complete! Type !trivia to play again!');
            this.endGame(channel);
            return;
        }

        if (game.autoMode) {
            this.gamesBotReply(channel, `⏭️  Next question in ${this.NEXT_QUESTION_DELAY / 1000} seconds...`);
            game.nextTimer = setTimeout(() => {
                game.nextTimer = null;
                // The game may have been stopped or replaced meanwhile
                if (this.activeTrivia[channel] === game) this.askQuestion(channel);
            }, this.NEXT_QUESTION_DELAY);
        } else {
            this.gamesBotReply(channel, 'Type !trivia for the next question!');
        }
    }

    /**
     * Process potential answer in channel
     */
    processAnswer(channel, client, text) {
        const game = this.activeTrivia[channel];

        // Check if there's an active question
        if (!game || game.answered) return;

        if (this.checkAnswer(text, game.question.answer)) {
            const timeTaken = Math.floor((Date.now() - game.startTime) / 1000);

            // Calculate points based on speed
            let points = 10;
            if (timeTaken <= 5) points = 15; // Fast answer bonus
            else if (timeTaken <= 10) points = 12;

            this.playerScores[client] = (this.playerScores[client] || 0) + points;

            this.gamesBotReply(channel, 'CORRECT! ' + client + ' got it in ' + timeTaken + ' seconds!');
            this.gamesBotReply(channel, '✨ +' + points + ' points! Total score: ' + this.playerScores[client]);

            this.finishQuestion(channel);
        }
    }

    /**
     * Show top scores
     */
    showTopScores(channel) {
        const scores = Object.entries(this.playerScores)
            .map(([name, score]) => ({ name, score }))
            .sort((a, b) => b.score - a.score);

        if (scores.length === 0) {
            this.gamesBotReply(channel, 'No scores yet! Play some trivia to get on the board!');
            return;
        }

        this.gamesBotReply(channel, '🏆 TOP TRIVIA PLAYERS 🏆');

        const medals = ['🥇', '🥈', '🥉'];
        const limit = Math.min(10, scores.length);
        for (let i = 0; i < limit; i++) {
            const medal = medals[i] || (i + 1) + '.';
            this.gamesBotReply(channel, medal + ' ' + scores[i].name + ': ' + scores[i].score + ' points');
        }
    }

    /**
     * Show player's own score
     */
    showPlayerScore(channel, client) {
        const score = this.playerScores[client] || 0;
        this.gamesBotReply(channel, client + ': You have ' + score + ' points');
    }

    /**
     * GamesBot main message handler
     */
    messageHandle(event) {
        const text = String(event.message || '');
        const client = event.nick;
        const channel = event.target;

        if (text.charAt(0) !== this.GAMES_PREFIX) {
            // Check if this is an answer to active trivia
            this.processAnswer(channel, client, text);
            return;
        }

        const parts = text.substring(1).trim().split(/\s+/);
        const command = parts[0].toLowerCase();

        switch (command) {
            case 'quiz':
            case 'quizz':
            case 'trivia':
                this.startTrivia(channel, parts.length > 1 ? parts[1] : null);
                break;

            case 'stop':
            case 'stoptrivia':
                if (this.activeTrivia[channel]) {
                    this.endGame(channel);
                    this.gamesBotReply(channel, '⏹️  Trivia game stopped. Type !trivia to start a new game!');
                } else {
                    this.gamesBotReply(channel, 'No active trivia game to stop.');
                }
                break;

            case 'score':
                this.showPlayerScore(channel, client);
                break;

            case 'top':
            case 'scores':
            case 'leaderboard':
                this.showTopScores(channel);
                break;

            case 'skip': {
                // Allow users to skip if no one is answering
                const game = this.activeTrivia[channel];
                if (game && !game.answered) {
                    if (Date.now() - game.startTime > this.SKIP_AFTER_MS) {
                        this.gamesBotReply(channel, 'Question skipped. The answer was: ' + game.question.answer);
                        this.finishQuestion(channel);
                    } else {
                        this.gamesBotReply(channel, `You can skip after ${this.SKIP_AFTER_MS / 1000} seconds of no correct answer.`);
                    }
                }
                break;
            }

            case 'triviahelp':
            case 'gamehelp':
                this.gamesBotReply(channel, 'GamesBot Commands:');
                this.gamesBotReply(channel, '!trivia - Start infinite trivia (auto-continues)');
                this.gamesBotReply(channel, '!trivia <N> - Play N rounds of trivia');
                this.gamesBotReply(channel, '!stop - Stop the current trivia game');
                this.gamesBotReply(channel, '!score - Check your score');
                this.gamesBotReply(channel, '!top - Show leaderboard');
                this.gamesBotReply(channel, `!skip - Skip current question (after ${this.SKIP_AFTER_MS / 1000}s)`);
                this.gamesBotReply(channel, 'Just type your answer in the channel to guess!');
                break;
        }
    }

    /**
     * Welcome message for GamesBot
     */
    joinHandle(event) {
        const client = event.nick;
        const channelName = event.channel;
        if (!this.activeTrivia[channelName]) {
            setTimeout(() => {
                this.bot.notice(client, this.GAMES_BOT_NICK + ' is ready! Type !trivia in ' + channelName + ' to play!');
            }, 3000);
        }
    }
}

module.exports = Trivia;
