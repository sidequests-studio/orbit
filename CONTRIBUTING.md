# Contributing to Orbit

Thanks for helping! Orbit is made by a small team, so a clear issue or a focused pull request goes a long way.

## Issues

- **Bugs:** what you did, what you expected, what happened instead, your Orbit version and your device (Windows,
  Mac, Android, iPhone, or which browser). Screenshots help. Remove private details first: passwords, invitation
  codes, addresses and other people's messages.
- **Ideas:** say what problem it solves for you.
- **Security problems:** don't post them in an issue. See [SECURITY.md](SECURITY.md).

## Pull requests

1. Fork the repository and make a branch.
2. Install Node.js 24 and pnpm 10, then run `pnpm install` in `source/`.
3. Make your change. Keep it focused and match the style of the code around it.
4. Run the checks in `source/`: `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm test`, plus
   `pnpm test:e2e` if you changed the interface.
5. Open the pull request: say what changed and how you tested it.

GitHub Actions runs the checks, and a member of the team reviews every pull request before it's merged.

## Ground rules

- Never commit passwords, API keys, tokens or personal data. Use the `*.example` settings files.
- By contributing, you agree that your contribution is licensed under the [GNU AGPL v3.0](LICENSE), like the rest of
  Orbit.
- Be kind: follow the [Code of Conduct](CODE_OF_CONDUCT.md).
