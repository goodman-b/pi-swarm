# Contributing

GitHub is the authoritative repository. Open issues and pull requests there.
Keep host-specific models, grants, and paths in `~/.pi/swarm.json`, not in a
private fork. Never commit credentials or runtime artifacts.

## Development

Work on a branch in a separate clone or worktree, not in a package directory
currently loaded by Pi.

Requirements:

- Node >= 22.19.0
- Python 3
- Pi 1.12.0 (`@earendil-works/pi-coding-agent@1.12.0`)

Run the tests:

```bash
npm test
```

The suite is offline and makes no model calls. It runs the Node checks
(`node test/run.mjs`) and then the Python board checks
(`python3 board/test-swarm-board.py`). It prints the Pi SDK version it ran
against; a green run against the wrong Pi version is not coverage.

For behavior changes, add a regression check and run a bounded live smoke
on a disposable workspace before release. Writer changes also need a live
apply smoke with a real gate. Offline tests alone do not prove that path.

## Pi Roam plugin check

The same package ships as a Pi Roam 1.12.0 plugin. Check it the same way
users install it:

```bash
pi-roam plugin check --json .
```

Expect an empty array (`[]`) and exit code 0. Pi Roam 1.12.0 bundles Node
>= 26.15.1, so run this with Pi Roam's own runtime, not your system Node.

## Release checklist

1. Update `package.json`'s version and `CHANGELOG.md` on a release branch.
   Use a new version for every npm publication. Do not move published tags.
2. Run `npm test` and the Pi Roam plugin check above.
   Run `npm pack --dry-run` and inspect the file list for private data.
3. Merge after review and green CI. From a clean checkout of that exact
   `main` commit, verify the version and create the matching annotated tag
   (`vX.Y.Z`). Push the tag to GitHub.
4. Publish with one of two paths:
   - **OIDC trusted publishing (preferred):** push the tag, register the
     trusted-publisher entry on npm for this package and repository
     first, then run the `publish.yml` workflow manually
     (Actions → Publish → Run workflow) with the tag as the `tag` input.
     The workflow runs the offline test suite, checks that the tag
     matches `package.json`, and runs
     `npm publish --provenance --access public`. No npm token is stored
     in the repo or CI. Publishing is deliberately *not* triggered by
     creating a GitHub release: a release cut before the trusted
     publisher is registered would otherwise fail the publish job.
     Create the GitHub release notes afterwards (step 5).
   - **Manual fallback:** from the same clean checkout, run
     `npm publish --access public` and complete npm's interactive
     authentication, including 2FA. No credentials belong in the repo or CI.
5. Verify `npm view @goodman-b/pi-swarm@X.Y.Z version dist.integrity` and
   the npm and Pi catalog pages. Create GitHub release notes from the
   changelog.
6. Upgrade a canary first, then other consumers deliberately. Pinned
   installs use `pi install npm:@goodman-b/pi-swarm@X.Y.Z`; reload Pi when
   idle. Roll back by installing the previous version and reloading.

The initial `v0.4.0` Git tag predates the scoped npm metadata and README
updates. npm 0.4.0 was published from `4d2b1ef`; runtime source is unchanged.
Keep that historical tag intact. Future tags and npm publications must use
exactly the same source commit.