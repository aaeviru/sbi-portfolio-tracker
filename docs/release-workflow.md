# Reviewing and releasing sbi-portfolio-tracker

A typical change can be accepted from local evidence. The maintainer decides when to merge and when to ship. Several merged PRs can ship together in one NAS update.

## From issue to merge

1. **Issue.** Describe the problem, desired outcome and acceptance criteria.
2. **PR.** The implementer opens a regular PR when the only decision left is whether to merge. Use a draft for unfinished work that needs early feedback or coordination. Keep the implementation, results and limitations in the PR.
3. **Evidence.** Record the tested commit, checks run and observed results. For UI work, provide a local preview, screenshot or short demo with synthetic data. Add regression tests for changed behavior. Reuse evidence for unchanged code and recheck affected paths after edits. Record any untested environments without handing routine checks to the maintainer.
4. **Review.** The maintainer reviews the result and decides whether to merge. Merging a feature does not publish a Docker image.

## When a test image helps

First try a local container with an isolated volume. If a specific question still depends on the NAS, document the question and what result would settle it. Examples include Synology mount permissions and the proxy address seen by Node.js. With approval, publish a separate `test-<commit>` tag and leave `latest` unchanged.

## Formal release

1. Review changes since the previous release. Update the app version, lockfile root and upgrade notes in all three READMEs in a release PR. The optional Chrome extension has its own version.
2. Build the Linux image from the tracked candidate files. Run `npm test` locally and in the image. Check startup with `npm run verify:linux`. For storage changes, rehearse the upgrade from the previous image on a disposable volume and check persistence after container recreation.
3. After maintainer approval and merge, compare the merged Git tree with the tested tree. If they differ, rebuild and recheck before publishing. Push the approved image to `iriyano/sbi-portfolio-tracker` under the exact version and `latest`. Verify both remote digests match. Publish the GitHub release as `v<version>` at the merge commit and verify the tag.
4. For the NAS update, back up SQLite and preserve the existing data mount and credentials. Record any deployment-only findings in the release discussion. Keep credentials and private portfolio data out of evidence.

## What the v0.4.0 trial established

[Settings #33](https://github.com/aaeviru/sbi-portfolio-tracker/pull/33) was accepted from previews and code review. The maintainer found the draft step unnecessary once work was ready. Local checks covered [pagination #35](https://github.com/aaeviru/sbi-portfolio-tracker/pull/35) and [CSV replay #37](https://github.com/aaeviru/sbi-portfolio-tracker/pull/37). For [release PR #38](https://github.com/aaeviru/sbi-portfolio-tracker/pull/38), both test runs passed 21 groups. A disposable volume preserved an FX record across the upgrade and the saved palette after recreation.

The maintainer reported no apparent issue after the [v0.4.0 update](https://github.com/aaeviru/sbi-portfolio-tracker/releases/tag/v0.4.0). No separate test image or repeated NAS acceptance run was needed for these changes. NAS feedback covered an initial check only. See [the trial record](https://github.com/aaeviru/sbi-portfolio-tracker/issues/34).
