#!/bin/sh
# Commit and push what a workflow produced:  sh pipeline/commit.sh "message" path...
msg=$1
shift
git config user.name "pool-bot"
git config user.email "pool-bot@users.noreply.github.com"
git add -- "$@"
if git diff --cached --quiet; then echo "nothing new to commit"; exit 0; fi
git commit -qm "$msg"
git stash -uq || true
for i in 1 2 3 4 5; do
  git pull -q --rebase -X theirs origin "$GITHUB_REF_NAME" && git push -q origin "HEAD:$GITHUB_REF_NAME" && exit 0
  sleep $((i * 4))
done
echo "could not push"
exit 1
