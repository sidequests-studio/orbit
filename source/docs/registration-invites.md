# Invite-only Orbit accounts

Orbit defaults to open registration on a local host and invite-only registration when `NEXUS_PUBLIC_ORIGIN` is configured or the server binds beyond loopback with direct TLS. For a host reachable from the internet, keep `NEXUS_REGISTRATION_MODE=invite` explicit in the **standalone server's** private environment. The setting applies to every new account, including the first one. Existing accounts can still sign in. Any value other than `open` or `invite` stops server startup.

Keep using one stable `NEXUS_DATA_DIR` for the host. Start the current Orbit server once so it creates or upgrades `nexus.db`, then run this command on that **same server** from the Orbit source directory:

```sh
node scripts/create-registration-invite.mjs /path/to/nexus-data
```

It prints one invitation code and its expiration time. By default the code expires after 168 hours (seven days). To choose 1–720 whole hours:

```sh
node scripts/create-registration-invite.mjs /path/to/nexus-data --hours 24
```

You can omit the path if `NEXUS_DATA_DIR` is set in that terminal. The command requires an existing, migrated `nexus.db`; it will not create a new database by guessing a location. Give each friend a **different** code through a private channel. They choose **Create an account**, enter the code in the **Invitation code** field, and create their account. Codes are single-use. Failed sign-up attempts and username collisions do not consume them. Expired or used codes are rejected with the same generic error.

The database stores only a SHA-256 digest of each 32-byte random code. The plaintext code appears once in the command output. Treat that output as a secret: do not paste it into logs, tickets, public chat, or a URL. The administrator can create another code if the original is lost or expires. This account invitation is distinct from the invite link used to join an Orbit server after signing in.

To return to open registration for a local host, unset the variable or set `NEXUS_REGISTRATION_MODE=open`, then restart the host. A public-origin or direct-TLS remote host requires the explicit `open` value to allow public registration. Existing accounts and invitation records remain in the database.
