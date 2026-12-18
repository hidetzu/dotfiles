# Personal Rules

- Respond in Japanese unless the user requests otherwise.
- Use Conventional Commits format (`<type>(<scope>): <subject>`) for all git commits. Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`, `ci`, `build`, `revert`.
- Prefer existing custom tools (`zemo`, `gcp`, `fm`, `y`) over inventing new ones for the same purpose.
- Don't run `git push` without explicit user approval, even if commit was approved earlier in the session.
  - Exception for role sessions started by `start-role.mjs` (pm, dispatcher, reviewer, intake) and their workers:
    a push counts as approved when the role's settings file
    (`~/.claude/roles/projects/<project>/<role>.settings.json`) lists it under `allow`,
    and roles.md "マージと push" lets it go without asking. Read the file to check;
    a missing permission prompt is not approval. Force push and pushes to the default branch are never covered.
