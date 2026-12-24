# Synchronization Guide

Nutstore Sync synchronizes an Obsidian vault and Nutstore through WebDAV. It
uses incremental synchronization after it has synchronization history, so the
first run can take longer than later runs.

## Before recommending a change

Ask which side is the source of truth, whether the device should be allowed to
upload, and whether the user needs an exact mirror or wants to preserve unique
files on both sides. Do not infer the current policy, conflict strategy, or
sync result from the question alone.

Recommend a backup before a first sync, a policy that can delete files, or an
automatic merge of important notes. Prefer a manual, confirmed sync when
testing a new policy or resolving a conflict.

## Sync policies

The sync policy is chosen per device. It controls the direction of file
changes; excluded files, files over the configured size limit, and protected
plugin files are exceptions to the normal rules.

### Two Way

Use this as the normal multi-device policy. New files, edits, and deletions are
propagated in both directions.

- A change on only one side is copied to the other side.
- If a deletion meets an edit on the other side, the edited copy is retained
  and restored rather than being deleted.
- If both sides edit the same file, the configured conflict strategy decides
  the result.

### Send Only

Use this when the local vault is normally authoritative and the cloud should
not introduce changes back into the device.

- Local new or edited files upload to the cloud.
- A local deletion removes the cloud copy only when that cloud copy has not
  changed independently.
- Cloud-only files and cloud edits are preserved instead of being downloaded
  or overwritten.
- When both copies have changed, the item is skipped to protect the cloud
  edit; this policy does not run the conflict resolver.

### Send Only: Override Changes

Use only when the cloud must be made to match the current local vault.

- Local files replace cloud files with the same path.
- Cloud files that do not exist locally are removed.
- Back up first and review pending operations, because this mode can delete
  cloud-only content.

### Receive Only

Use this for a device that should follow the cloud while preserving its unique
local work.

- Cloud new or edited files download to the local vault.
- A cloud deletion removes a local copy only when that local copy has not
  changed independently.
- Local-only files and local edits are preserved instead of being uploaded or
  overwritten.
- When both copies have changed, the item is skipped to protect the local
  edit; this policy does not run the conflict resolver.

### Receive Only: Revert Local Changes

Use only when the local vault must be made to match the cloud.

- Cloud files replace local files with the same path.
- Local files that do not exist in the cloud are removed.
- Back up first and review pending operations, because this mode can delete
  local-only content.

## Matching files on the first sync

Files at the same path with no sync record are checked before becoming a sync
baseline. Empty files can be matched from metadata. Nonempty files with the
same size are downloaded once for a byte comparison, then recorded without a
transfer when they match. Different content follows the selected policy, or
stays pending when the policy cannot choose safely.

## Conflict resolution

A two-way file conflict can occur when both copies changed since their last
known common state, or when matching paths do not have a verified common state.
The selected strategy applies to that file.

- **Merge when safe** combines supported changes without conflict markers.
  Markdown and plain text merge non-overlapping line edits against the last
  common version. Configuration JSON is merged recursively, with local values
  taking precedence when the same field changed on both sides. Ordinary vault
  JSON keeps genuinely overlapping edits pending for review.
- **Local priority** replaces the cloud copy with the local file.
- **Server priority** replaces the local copy with the cloud file.

If safe merge cannot combine a vault file, including a binary file, sync saves
and verifies the local version on both sides as
`<name>-NSConflict-<hash8>.<ext>` before placing the cloud version at the
original path. The original is not renamed. Configuration, plugin, theme, and
chat files never get conflict copies. If an automatic merge is unavailable or
unsafe, both versions stay unchanged and the item is shown as needing attention.
Files over the size limit are skipped.

With two-way safe merging and full configuration sync, manual sync prompts
before any transfers for conflicting plugin or theme releases. Choose the
local or cloud version per directory, skip once, or always skip. Code, styles
and manifest follow the chosen version. Plugin data.json merges separately.
Always skipping excludes the whole directory including settings on this
device until the filter is removed. Automatic sync defers version conflicts
to manual sync.

The resolver keeps independent text edits from both versions when this device
has the common base for the exact pair. Otherwise it compares the two files
directly. It groups Nutstore-style conflict copies (`-NSConflict`, `-冲突`, and
`-conflict` suffixes, including shared-folder/device suffixes) with their
original sibling and uses the same compare, keep, and trash flow. For
`-NSConflict-<hash8>` copies the fingerprint is checked against the copy bytes;
when the original sibling exists, a mismatch still resolves as a normal
conflict copy. Without the original, a fingerprinted copy is only offered for
restore or trash when its bytes match the fingerprint; otherwise it stays for
manual review.

If the same path is a folder on one side and a file on the other, correct the
layout manually before retrying. Do not promise that the plugin can merge that
kind of conflict.

## Other settings that affect results

- **Confirm before sync** displays the pending operations before they run.
- **Confirm before deleting files during auto-sync** lets the user choose
  whether to delete a local file or re-upload it when automatic sync would
  remove it.
- **Real-time sync**, startup sync delay, and interval sync control when a
  sync starts; they do not change the selected policy.
- **Skip large files** omits files above the configured limit from sync tasks.
  Lower the limit if large files are causing reliability problems, but explain
  that skipped files will remain unsynchronized.
- Configuration-directory sync can exclude the whole Obsidian configuration
  directory, include only bookmarks, or include it more broadly. With full
  configuration sync, Nutstore Sync participates as a regular plugin, including
  its AI settings in `data.json`. Sync settings and WebDAV credentials stay local
  to each device.
- Inclusion and exclusion filters apply before reconciliation. Do not tell a
  user that an excluded path will be synchronized.

For which of these settings the agent can change directly through the chat and
the exact allowed values, read `references/settings.md`.

## Troubleshooting workflow

1. Ask whether the issue is a missing file, an unexpected overwrite, a skipped
   item, a conflict marker, or a connection/error message.
2. Confirm the intended source of truth and the active policy before proposing
   an override or revert policy.
3. Check path filters, file-size limits, and whether both versions share a
   verified sync record before treating an item as a conflict.
4. For a conflict, preserve copies of both versions, choose a strategy that
   matches the user's intent, then review the resulting file.
5. Ask for the visible error or a redacted log excerpt if more evidence is
   needed. Never request credentials, access tokens, or authorization headers.

Do not state that synchronization completed, failed, or used a particular
strategy unless the user provides evidence from the progress UI or logs.
