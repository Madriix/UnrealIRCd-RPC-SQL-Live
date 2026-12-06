<h1>UnrealIRCd RPC → SQL Live</h1>

## About ##

New project in the process of being created. Its purpose is to enable the live recording of UnrealIRCd JSON-RPC data into a MySQL/MariaDB database, additionally aided by a bot connected to the IRC server.

## Features ##

:heavy_check_mark: UnrealIRCd Real-Time RPC in MySQL

:heavy_check_mark: Works with a robot connected to IRC

:heavy_check_mark: A trivia quiz is built into the bot (without a saved database)

## Technologies ##

The following tools were used in this project:

- [Node.js](https://nodejs.org/en/)
- [irc-framework](https://github.com/kiwiirc/irc-framework)
- [unrealircd-rpc-node](https://github.com/Madriix/unrealircd-rpc-node)

## Starting ##

```bash
# Clone this project
$ git clone https://github.com/madriix/unrealircd-rpc-sql-live

# Access
$ cd unrealircd-rpc-sql-live

# Install dependencies
$ npm install

# Run the project
$ npm start
```

Requires Node.js 20.19 or newer.

## Configuration ##
Configure `config.example.js`, then rename it to `config.js`

The MySQL user needs the `CREATE`, `DROP`, `CREATE VIEW`, `SELECT`, `INSERT`, `UPDATE` and `DELETE` privileges on the database.

If MySQL is not reachable at startup, the bot waits and retries every 10 seconds. After a MySQL outage, everything is resynchronised automatically.

On a fatal error the process exits: run it with a process manager (pm2, systemd, docker `restart: always`) so it restarts automatically.

## Expected result ##
The robot records the list of JSON-RPC users in real time.

Currently, these are updated in real time:

- `unrealrpc_users` (table)
- `unrealrpc_channels` (table)
- `unrealrpc_top_countries` (**view**, computed from `unrealrpc_users`; query it like a table)

Some data is updated every x seconds (`config.mysql.saveInterval`), such as the reputation, dates, vhosts, modes etc... in the `unrealrpc_users` and `unrealrpc_channels` tables. Each full synchronisation replaces the content in a single transaction, so readers never see an empty or half-filled table.


This project is a test; I'm not sure if I'll continue.

## License ##

This project is under license from MIT.


&#xa0;

<a href="#top">Back to top</a>
