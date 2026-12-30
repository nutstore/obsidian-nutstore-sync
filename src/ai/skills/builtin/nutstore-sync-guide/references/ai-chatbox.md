# AI ChatBox

The plugin includes an AI Agent that can read, edit, and manage vault files
through natural-language requests. It supports compatible AI providers and
can carry out multi-step tasks with the tools available in the current chat.

## Approval behavior

Before making a change, the agent requests approval by default. The user can
approve an individual operation, approve an operation type for the current
session, or enable YOLO mode in settings to auto-approve operations.

## Memory

When memory is enabled in the AI settings (it is by default), the agent
remembers the user's preferences, conventions, decisions, and ongoing work
across sessions. It records what it learns on its own, without asking first,
and also follows explicit requests.
Everything it remembers lives in one Markdown file, `.agents/nutstore-sync/MEMORY.md` in
the plugin directory. Configured memory paths must stay inside that directory.
Each nonblank physical line is one memory, including plain text, headings and
list items; no special Markdown format is required. New memories are appended
as plain lines. The agent forgets lines using content hashes shown in its
context, validated against the current file before deletion. Moving lines or
editing other lines does not change their IDs; forgetting a hash removes all
identical copies of that line. IDs are never
written into the note. The note is created the first time something is remembered.

- The user can also ask the agent to remember, correct, or forget something
  in plain language. Memory changes never wait for approval; instead each one
  appears in the chat and can be undone by recalling the message with its
  changes restored.
- The user can view and edit memory from the AI settings or with the **Edit AI
  memory** command. The file is stored in the hidden plugin directory.
- The agent reads the current memory file before each user message.
- Workspace context injects only memory lines whose content hashes have not
  appeared in the visible context. Reordering or deleting lines sends no
  memory update; editing a line sends only its new content. After context
  compression or reset, current lines missing from retained context can be
  disclosed again. Explicit memory tool edits still report what was forgotten.

## Run HTML in chat

When the agent's reply contains an HTML code block, the chat shows a Run
toggle that renders the code in a sandboxed preview pane inside the message
(scripts, forms, and popups are allowed, but the pane is sandboxed). Use it
to preview generated pages, UI prototypes, or widgets without leaving
Obsidian.

## Sessions are files

Chat sessions persist as individual JSON files in the vault:

```text
.agents/nutstore-sync/
└── sessions/v2/<bucket>/<id>.json
```

The first hexadecimal digit of the SHA-256 hash of the session ID selects
one of sixteen buckets. Each file can hold a title alongside the snapshot.
If the title is missing, Chatbox derives one from the first user message
with text when you open the conversation. It saves that title with the next edit.

Chatbox sorts history by each conversation's last update and opens the
most recently updated readable session on startup. Viewing a conversation
leaves its position unchanged. If a session is missing its update time,
Chatbox uses the last timestamped message in the main conversation, then
the session or main agent's creation time. Undated sessions appear last.
Chatbox caches these sort times locally and loads titles as history rows come
into view. Opening history or a conversation leaves its file unchanged.

Vault sync refreshes an open conversation when it is idle. During a reply,
Chatbox merges incoming changes on save and refreshes the conversation when
the current work finishes. Unsent drafts stay local.

Context can be compressed manually or automatically, and a message can be
recalled, optionally restoring the file changes it made.

Do not say a provider, model, or approval setting is configured unless the
user supplies that information or it is available in the current workspace.
