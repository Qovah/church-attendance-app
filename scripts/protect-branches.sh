#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
repository="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"

for branch in staging main; do
  gh api --method PUT "repos/$repository/branches/$branch/protection" \
    --input .github/branch-protection.json \
    --jq '{branch: .url, checks: .required_status_checks.contexts, enforce_admins: .enforce_admins.enabled, approving_reviews: .required_pull_request_reviews.required_approving_review_count, resolved_discussions: .required_conversation_resolution.enabled}'
done
