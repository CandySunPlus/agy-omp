# Publishing the project website

The reviewed source lives in `site/` on `dev`. GitHub Pages serves the root
of `gh-pages` at https://candysunplus.github.io/agy-omp/. In this repository's
**Settings → Pages**, choose **Deploy from a branch**, **gh-pages**, **/ (root)**.
Keep the default domain. No application release or version change is required.
The two README files reach `main` with the next application release.

## Update after review

Run from the repository root in Bash. First verify the remote and the reviewed
commit. Use the approved merge SHA if dev has since advanced. Review every
file, including deletions. Stop if the publishing branch has unrelated content
or a custom domain. Only the static files and an empty `.nojekyll` belong there.

```bash
git remote get-url origin
git fetch origin dev:refs/remotes/origin/dev gh-pages:refs/remotes/origin/gh-pages
source_commit=$(git rev-parse 'origin/dev^{commit}')
git ls-tree -r "$source_commit:site"
git ls-tree -r origin/gh-pages
```

Use an isolated Git index to snapshot the site without touching your worktree.
The new commit records the source SHA and retains the previous deployment as
its parent. A normal push rejects concurrent updates.

```bash
(
  set -eu
  parent=$(git rev-parse origin/gh-pages)
  scratch=$(mktemp -d)
  export GIT_INDEX_FILE="$scratch/index"
  git read-tree "$source_commit:site"
  empty=$(git hash-object -w --stdin </dev/null)
  git update-index --add --cacheinfo "100644,$empty,.nojekyll"
  tree=$(git write-tree)
  git diff --stat "$parent" "$tree"
  release=$(git commit-tree "$tree" -p "$parent" -m "Publish site from $source_commit")
  git push origin "$release:refs/heads/gh-pages"
)
```

Check the Pages build, HTTPS home page, local assets and documentation links.
For rollback, repeat the same steps with the previous known-good source SHA.
Never rewrite branch history. To withdraw the first deployment, unpublish
the site in this repository's Pages settings.
