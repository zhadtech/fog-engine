# Security

## Report a problem

Report a security problem through GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Say what the problem is, which version or commit it is in, and how to show it.

Do not open a public issue or a pull request for a security problem, and do not describe it anywhere in public until
a fix is out.

Never include a real location track in a report. If a track is needed to show the problem, make one up.

## What counts

- code in `src/fog/` that can reach the network, a file outside the repository, a child process or anything else
  outside its own inputs;
- a way past the checks in `scripts/check.ts` or the CI workflow;
- a mask, a tile id or a position that makes the engine write to a tile it should not touch;
- anything in the repository that discloses a person's location.

## What happens next

The maintainer answers in the report. When the problem is confirmed, the fix is made in private and published with a
security advisory that credits you, unless you ask not to be named.
