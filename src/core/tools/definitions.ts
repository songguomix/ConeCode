// The agent's tool catalog — ONE source of truth, used two ways:
//
//   1. NATIVE tool calling: converted to each provider's function-calling wire
//      format (OpenAI `tools`, Anthropic `tools`, Gemini `functionDeclarations`)
//      so the model emits structured tool_calls the API guarantees are valid.
//   2. PROMPT tool calling (the legacy path): the same catalog is rendered into
//      the ```json instructions in the system prompt for models/endpoints with
//      no function-calling support.
//
// Both paths converge on the SAME action objects executed by chat.store, so a
// tool only ever has to be described once here.

export interface JsonSchema {
  type: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema & { type: 'object' };
  /** Read-only tools stay available in Plan Mode; mutating ones are withheld. */
  mutating?: boolean;
  /** Usage line for the prompt-based fallback (mirrors the JSON shape). */
  promptExample?: string;
}

const str = (description: string): JsonSchema => ({ type: 'string', description });

/**
 * The built-in tools. Names match the `action` values chat.store executes, so a
 * native tool call maps to an action by name alone.
 */
export const PLUGIN_TOOLS: Record<string, string[]> = {
  'github-sync': ['github_push', 'github_release', 'github_pr_reply'],
  'perf-monitor': ['perf_snapshot', 'perf_monitor', 'perf_inspect'],
  'image-gen': ['generate_image'],
  'auto-screenshot': ['auto_screenshot'],
  'aegis-search': ['web_search'],
};

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: 'ui_catalog', description: 'Discover the public ConeCode UI component library and layout operations. No private layout or usage data.',
    parameters: { type: 'object', properties: {} }, promptExample: '{"action":"ui_catalog"}',
  },
  {
    name: 'ui_propose', mutating: true,
    description: 'Only for explicit requests to customize ConeCode itself. Call ui_catalog first. Preview a batch of sidebar widgets, panel moves or split sizes for local user approval. Never include secrets or project contents.',
    parameters: { type: 'object', required: ['changes'], properties: { changes: str('JSON array of 1–12 operations from ui_catalog, encoded as a string') } },
    promptExample: JSON.stringify({ action: 'ui_propose', changes: '[{"id":"terminal","zone":"top"}]' }),
  },
  {
    name: 'plugin_list',
    description: 'Discover official and custom plugins, enabled state, dedicated tools and plugin_call operations with arguments. Market tools and commands are exposed separately via MCP.',
    parameters: { type: 'object', properties: { id: str('Optional plugin ID') } },
    promptExample: '{"action":"plugin_list"}',
  },
  {
    name: 'plugin_call',
    description: 'Run an enabled plugin operation from plugin_list, including GitHub branches and issue/PR replies, Aegis URL checks, security-review, todo-scan, commit-msg, repo-map, performance, gallery and screenshot history. Pass operation parameters inside args. Never pass credentials.',
    parameters: {
      type: 'object', required: ['id', 'operation'],
      properties: { id: str('Plugin ID'), operation: str('Operation name from plugin_list'), args: { type: 'object', description: 'Parameters listed for this operation' } },
    },
    mutating: true,
    promptExample: '{"action":"plugin_call","id":"aegis-search","operation":"scan","args":{"urls":["https://example.com"]}}',
  },
  {
    name: 'credential_list',
    description:
      'List user-saved credentials (accounts, passwords metadata, server IPs, ports, URLs, notes) that the user authorized for AI access under Settings → Passwords. ' +
      'Never returns passwords themselves — call credential_get with an entry id when you need to log in or authenticate.',
    parameters: {
      type: 'object',
      properties: { query: str('Optional filter by name, server IP/host, username, URL or notes') },
    },
    promptExample: '{"action": "credential_list", "query": "production server"}',
  },
  {
    name: 'credential_get',
    description:
      'Retrieve a user-saved credential (username, password, server IP, port, login URL) that the user authorized for AI access. ' +
      'Pass "id" from credential_list, or a specific "query". Use only for the user\'s authorized task and never echo the password in your final reply.',
    parameters: {
      type: 'object',
      properties: {
        id: str('Exact credential id from credential_list'),
        query: str('Optional search query if id is unknown; if several entries match, returns candidates to pick from'),
      },
    },
    promptExample: '{"action": "credential_get", "id": "credential-id"}',
  },
  {
    name: 'read_file',
    description: 'Read text from a local file. For PNG, JPEG, WebP or GIF, the image itself is returned for visual inspection. Use an absolute path.',
    parameters: {
      type: 'object',
      properties: { path: str('Absolute path to the file') },
      required: ['path'],
    },
    promptExample: '{"action": "read_file", "path": "/absolute/path"}',
  },
  {
    name: 'view_image',
    description: 'Inspect a local PNG, JPEG, WebP or GIF directly with the vision model. Use this for existing images instead of opening an app, taking a screenshot or printing base64.',
    parameters: { type: 'object', properties: { path: str('Local image path, absolute or relative to the open project') }, required: ['path'] },
    promptExample: '{"action": "view_image", "path": "/absolute/path/image.png"}',
  },
  {
    name: 'list_dir',
    description: 'List the entries of a directory (files and subdirectories).',
    parameters: {
      type: 'object',
      properties: { path: str('Absolute path to the directory') },
      required: ['path'],
    },
    promptExample: '{"action": "list_dir", "path": "/absolute/path"}',
  },
  {
    name: 'search',
    description: 'Search file contents across the workspace (grep). Returns matching file:line: text.',
    parameters: {
      type: 'object',
      properties: {
        query: str('Text or regular expression to search for'),
        path: str('Optional absolute directory to limit the search to; defaults to the workspace root'),
        isRegex: { type: 'boolean', description: 'Treat query as a regular expression' },
      },
      required: ['query'],
    },
    promptExample: '{"action": "search", "query": "functionName", "path": "/optional/dir", "isRegex": false}',
  },
  {
    name: 'glob',
    description: 'Find files whose path matches a glob pattern, e.g. "**/*.tsx".',
    parameters: {
      type: 'object',
      properties: {
        pattern: str('Glob pattern, e.g. **/*.ts'),
        path: str('Optional absolute directory to search in; defaults to the workspace root'),
      },
      required: ['pattern'],
    },
    promptExample: '{"action": "glob", "pattern": "**/*.tsx", "path": "/optional/dir"}',
  },
  {
    name: 'edit_file',
    description:
      'Modify an existing file. PREFERRED form is a precise replace: pass "old" (an exact snippet that appears EXACTLY ONCE in the file) and "new". Pass "content" instead only to rewrite the whole file.',
    parameters: {
      type: 'object',
      properties: {
        path: str('Absolute path to the file'),
        old: str('Exact existing snippet to replace — must appear exactly once in the file'),
        new: str('Replacement text for the "old" snippet'),
        content: str('Full new file contents (whole-file rewrite; use instead of old/new)'),
        description: str('One-line summary of what this edit changes'),
      },
      required: ['path'],
    },
    mutating: true,
    promptExample:
      '{"action": "edit_file", "path": "/absolute/path", "old": "exact existing snippet", "new": "replacement", "description": "what changed"}',
  },
  {
    name: 'create_file',
    description: 'Create a new file (or overwrite an existing one) with the given contents.',
    parameters: {
      type: 'object',
      properties: {
        path: str('Absolute path to the file'),
        content: str('File contents'),
      },
      required: ['path', 'content'],
    },
    mutating: true,
    promptExample: '{"action": "create_file", "path": "/absolute/path", "content": "file content"}',
  },
  {
    name: 'create_dir',
    description: 'Create a directory, including any missing parent directories.',
    parameters: {
      type: 'object',
      properties: { path: str('Absolute path to the directory') },
      required: ['path'],
    },
    mutating: true,
    promptExample: '{"action": "create_dir", "path": "/absolute/path"}',
  },
  {
    name: 'delete',
    description: 'Delete a file or directory.',
    parameters: {
      type: 'object',
      properties: { path: str('Absolute path to delete') },
      required: ['path'],
    },
    mutating: true,
    promptExample: '{"action": "delete", "path": "/absolute/path"}',
  },
  {
    name: 'rename',
    description: 'Rename or move a file or directory.',
    parameters: {
      type: 'object',
      properties: {
        oldPath: str('Current absolute path'),
        newPath: str('New absolute path'),
      },
      required: ['oldPath', 'newPath'],
    },
    mutating: true,
    promptExample: '{"action": "rename", "oldPath": "/old", "newPath": "/new"}',
  },
  {
    name: 'copy',
    description: 'Copy a file or directory.',
    parameters: {
      type: 'object',
      properties: {
        srcPath: str('Absolute source path'),
        destPath: str('Absolute destination path'),
      },
      required: ['srcPath', 'destPath'],
    },
    mutating: true,
    promptExample: '{"action": "copy", "srcPath": "/src", "destPath": "/dst"}',
  },
  {
    name: 'exec',
    description:
      'Run a shell command and return its stdout/stderr/exit code. Commands are killed after 5 minutes and stdin is closed — never run servers, watchers, or interactive prompts.',
    parameters: {
      type: 'object',
      properties: {
        command: str('The shell command to run'),
        cwd: str('Absolute working directory; defaults to the workspace root'),
      },
      required: ['command'],
    },
    mutating: true,
    promptExample: '{"action": "exec", "command": "ls -la", "cwd": "/working/dir"}',
  },
  {
    name: 'open_app',
    description: 'Open an application or URL with the OS default handler.',
    parameters: {
      type: 'object',
      properties: { name: str('Application name or URL') },
      required: ['name'],
    },
    promptExample: '{"action": "open_app", "name": "Safari"}',
  },
  {
    name: 'open_path',
    description: 'Open a file or folder in the OS default application.',
    parameters: {
      type: 'object',
      properties: { path: str('Absolute path to open') },
      required: ['path'],
    },
    promptExample: '{"action": "open_path", "path": "/absolute/path"}',
  },
  {
    name: 'remember',
    description:
      'Record something worth carrying into future sessions. Use it the moment the user says to remember something, ' +
      'corrects how you work, or tells you a durable fact about this project — do not wait to be asked twice. ' +
      'Save lasting rules and facts. Omit changing values such as the active branch, current build status, ' +
      'or a temporary setting. Look up their latest values when needed. Never store secrets.',
    parameters: {
      type: 'object',
      properties: {
        text: str('The rule or fact, written as guidance to yourself, under 200 characters'),
        kind: {
          type: 'string',
          description: 'workflow = how work should be done; project = what is true about this codebase; codeIssue = a defect pattern to watch for; style = how to talk to them; fact = anything else',
          enum: ['workflow', 'project', 'codeIssue', 'style', 'fact'],
        },
        why: str('One short clause of evidence — what happened that makes this true. Give it for workflow and project.'),
      },
      required: ['text', 'kind'],
    },
    promptExample: '{"action": "remember", "kind": "workflow", "text": "Run the tests and report real output before calling a task done", "why": "asked twice after a claim that turned out untested"}',
  },
  {
    name: 'memory_search',
    description:
      'Search ConeCode long-term memory (global facts, project knowledge, past episodes, reusable lessons) before re-solving a problem. ' +
      'Returns ranked memories with source, version and status. Read-only. Use it when the user refers to earlier work, when a bug looks familiar, or before making a decision that may already have been made.',
    parameters: {
      type: 'object',
      properties: {
        query: str('What to look for, in natural language or keywords'),
        scope: {
          type: 'string',
          description: 'all = global + current project (default); project = current project only; global = cross-project user preferences/facts',
          enum: ['all', 'project', 'global'],
        },
        layers: {
          type: 'array',
          description: 'Optional layer filter: global, project, episodic, semantic, working',
          items: { type: 'string', enum: ['global', 'project', 'episodic', 'semantic', 'working'] },
        },
        limit: { type: 'integer', description: 'Maximum results, 1–20 (default 8)' },
      },
      required: ['query'],
    },
    promptExample: '{"action": "memory_search", "query": "network module timeout bug", "scope": "all", "limit": 8}',
  },
  {
    name: 'page_navigate',
    description:
      'Open a page in the built-in browser. Any https URL works with no project open (driven headless: snapshot/click/fill keep working on it). ' +
      'With no url, starts the project\'s dev server and opens it — this is how you check your own work on a web project. ' +
      'Use "reload" after editing files, or "back" to go back.',
    parameters: {
      type: 'object',
      properties: {
        url: str('https address to open, or "#N" for the Nth hit of the latest web_search. Omit to start and open the project\'s dev server.'),
        history: { type: 'string', description: 'Reload the current page or go back instead of opening a url', enum: ['reload', 'back'] },
      },
    },
    mutating: true,
    promptExample: '{"action": "page_navigate", "url": "https://example.com/docs"}',
  },
  {
    name: 'page_snapshot',
    description:
      'Read the open page as an outline of its elements, each interactive one tagged with a ref like [e3]. ' +
      'Use the refs with page_click and page_fill — never guess a CSS selector, and never guess coordinates. ' +
      'Refs are only valid until the page changes, so snapshot again after anything that redraws it.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "page_snapshot"}',
  },
  {
    name: 'page_click',
    description: 'Click an element by its ref from the last page_snapshot. Returns a fresh snapshot of what the click produced.',
    parameters: {
      type: 'object',
      properties: { ref: str('Element ref from the last snapshot, e.g. "e3"') },
      required: ['ref'],
    },
    mutating: true,
    promptExample: '{"action": "page_click", "ref": "e3"}',
  },
  {
    name: 'page_fill',
    description: 'Put text into an input, textarea or contenteditable by its ref. Works with React-style controlled inputs.',
    parameters: {
      type: 'object',
      properties: {
        ref: str('Element ref from the last snapshot'),
        text: str('Text to put in the field'),
        submit: { type: 'boolean', description: 'Press Enter / submit the form afterwards' },
      },
      required: ['ref', 'text'],
    },
    mutating: true,
    promptExample: '{"action": "page_fill", "ref": "e1", "text": "hello", "submit": true}',
  },
  {
    name: 'page_eval',
    description:
      'Evaluate a JavaScript expression in the open page and return the result. Use it to check state a snapshot does not show — ' +
      'computed styles, a value in localStorage, the text of one specific node. For inspection, not for building the UI.',
    parameters: {
      type: 'object',
      properties: { expression: str('JavaScript expression, e.g. document.querySelector(".total").textContent') },
      required: ['expression'],
    },
    promptExample: '{"action": "page_eval", "expression": "document.title"}',
  },
  {
    name: 'page_console',
    description: 'Recent console output and errors from the open page, plus the dev server\'s own output. Check this when the page looks wrong or blank.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "page_console"}',
  },
  {
    name: 'computer',
    description:
      'View and control one selected app window on the user\'s computer. Start with screenshot to inspect that window. ' +
      'If the task requires a different app, call list_apps for available IDs, then switch_app with the exact ID. ' +
      'Take a fresh screenshot after switching and before each input action. Use window-local image coordinates, never desktop coordinates. ' +
      'Each pointer action requires a coordinate. On macOS, use left_click on accessible controls or keyboard input; other pointer gestures are unavailable. ' +
      'Windows supports basic pointer input, text and unmodified keys. Do not use system shortcuts to switch apps. ' +
      'Send a screenshot request and the input based on it in separate tool turns.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'The interaction to perform',
          enum: [
            'list_apps', 'switch_app', 'screenshot', 'cursor_position', 'mouse_move', 'left_click', 'right_click',
            'middle_click', 'double_click', 'triple_click',
            'left_click_drag', 'key', 'hold_key', 'type', 'scroll', 'wait',
          ],
        },
        targetId: str('Exact app window ID returned by list_apps; required only for switch_app.'),
        coordinate: {
          type: 'array',
          description: '[x, y] relative to the selected window screenshot. Required for pointer actions.',
          items: { type: 'integer' },
        },
        start_coordinate: {
          type: 'array',
          description: '[x, y] the drag starts from, for left_click_drag',
          items: { type: 'integer' },
        },
        text: str('Text to type, or an app key for key/hold_key (e.g. "Return" or "cmd+s" on macOS).'),
        scroll_direction: { type: 'string', description: 'Direction to scroll', enum: ['up', 'down', 'left', 'right'] },
        scroll_amount: { type: 'integer', description: 'Number of scroll clicks (default 3)' },
        duration: { type: 'integer', description: 'Seconds, for wait and hold_key (max 30)' },
      },
      required: ['action'],
    },
    mutating: true,
    promptExample: '{"action": "computer", "command": "list_apps"} or {"action": "computer", "command": "switch_app", "targetId": "<id from list_apps>"} or {"action": "computer", "command": "left_click", "coordinate": [420, 310]}',
  },
  {
    name: 'system_info',
    description: 'Get the host OS, architecture, CPU count, and memory.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "system_info"}',
  },
  {
    name: 'perf_snapshot',
    description: 'Check ConeCode itself for performance defects / 性能巡检 (live renderer heap, process memory RSS, load, anomalies). 做好了一版本新软件时必须调用测试基本性能。Use whenever checking software basic performance, verifying a new software version, slowness, memory leaks, or as required in RSI verification cascade.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "perf_snapshot"}',
  },
  {
    name: 'perf_monitor',
    description: 'Alias for perf_snapshot / 性能巡检. 做好了一版本新软件时必须调用测试基本性能。Inspect current memory, CPU load, and detect performance defects or leaks.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "perf_monitor"}',
  },
  {
    name: 'perf_inspect',
    description: 'Alias for perf_snapshot / 性能巡检. 做好了一版本新软件时必须调用测试基本性能。Inspect current memory, CPU load, and detect performance defects or leaks.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "perf_inspect"}',
  },
  {
    name: 'cost_snapshot',
    description: 'Read this conversation\'s spend so far, the per-episode budget, and cost-lock state. Call it at the start and end of every RSI episode to measure that episode\'s cost against its budget.',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "cost_snapshot"}',
  },
  {
    name: 'run_background',
    description: 'Start a long job (download, build, test suite, research) in a fresh background conversation and keep working. The result is delivered back into THIS conversation automatically when it finishes. End your turn after delegating unless you have independent work — do not poll or wait.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Complete instruction for the background run, as you would write it to a colleague.' },
      },
      required: ['task'],
    },
    promptExample: '{"action": "run_background", "task": "Download the 2GB dataset to /tmp/data and verify its checksum"}',
  },
  {
    name: 'background_status',
    description: 'List background tasks started from this conversation and their state (running/done).',
    parameters: { type: 'object', properties: {} },
    promptExample: '{"action": "background_status"}',
  },
  {
    name: 'update_todos',
    description:
      'Replace the visible task checklist. Send EVERY item with its current status on each call, with exactly one item in_progress.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'The complete checklist',
          items: {
            type: 'object',
            properties: {
              content: str('What this step does'),
              status: { type: 'string', description: 'Current state', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
    promptExample:
      '{"action": "update_todos", "todos": [{"content": "Step description", "status": "pending"}, {"content": "...", "status": "in_progress"}]}',
  },
  {
    name: 'git_status',
    description: 'Read-only `git status` for the workspace.',
    parameters: {
      type: 'object',
      properties: { cwd: str('Absolute repository path; defaults to the workspace root') },
    },
    promptExample: '{"action": "git_status"}',
  },
  {
    name: 'git_diff',
    description: 'Read-only `git diff` for the workspace, optionally limited to one file.',
    parameters: {
      type: 'object',
      properties: {
        path: str('Optional absolute file path to diff'),
        cwd: str('Absolute repository path; defaults to the workspace root'),
      },
    },
    promptExample: '{"action": "git_diff", "path": "/optional/file"}',
  },
  {
    name: 'web_fetch',
    description: 'Fetch an https URL and return its readable text. Static pages come from a fast fetch; JavaScript-heavy pages are automatically re-rendered in the built-in browser. Plain http is upgraded to https. Pass "#N" to open the Nth hit of the latest web_search instead of a URL.',
    parameters: {
      type: 'object',
      properties: { url: str('The https URL to fetch, or "#N" for the Nth hit of the latest web_search') },
      required: ['url'],
    },
    promptExample: '{"action": "web_fetch", "url": "https://..."}',
  },
  {
    name: 'web_search',
    description: 'Search the web (https) and return numbered hits: title, domain, one-line snippet. A fast fetch answers most asks; pages that resist it are rendered in the built-in browser automatically. Open a hit later with web_fetch/page_navigate using its "#N" — never re-paste a URL. Prefer this over navigating to a search engine by hand.',
    parameters: {
      type: 'object',
      properties: { query: str('Search terms') },
      required: ['query'],
    },
    promptExample: '{"action": "web_search", "query": "search terms"}',
  },
  {
    name: 'download',
    description: 'Download a file from a URL to an absolute path on disk.',
    parameters: {
      type: 'object',
      properties: {
        url: str('Source URL'),
        path: str('Absolute destination path'),
      },
      required: ['url', 'path'],
    },
    promptExample: '{"action": "download", "url": "https://...", "path": "/absolute/dest/file.ext"}',
  },
  {
    name: 'use_skill',
    description:
      'Load the full instructions for an installed skill. Call this BEFORE doing work the skill covers, then follow what it returns — its guidance overrides your defaults for that task.',
    parameters: {
      type: 'object',
      properties: { id: str('The skill id, exactly as listed in the installed-skills block') },
      required: ['id'],
    },
    promptExample: '{"action": "use_skill", "id": "code-review"}',
  },
  {
    name: 'spawn_agent',
    description:
      'Delegate a read-only investigation to a sub-agent that returns a findings report. Use for broad searches whose intermediate output you do not need.',
    parameters: {
      type: 'object',
      properties: { task: str('What to investigate and report back') },
      required: ['task'],
    },
    promptExample: '{"action": "spawn_agent", "task": "what to investigate and report back"}',
  },
  {
    name: 'github_push',
    description:
      'Push this project through the GitHub plugin (Git CLI + connected account/token), NEVER with popups or modal dialogs. ' +
      'Every push is confirmed in the AI conversation itself: first call without confirmed (or confirmed=false) to get the destination repo and branch summary, then ask the user directly in your normal chat message whether the repository is right and whether to upload/push, and end your turn. ' +
      'Only after the user explicitly agrees in chat, call again with confirmed=true and the agreed repo/sourceBranch/targetBranch to push. ' +
      'The plugin uses the connected GitHub account or saved credentials; let the plugin run the operation and report its outcome.',
    parameters: {
      type: 'object',
      properties: {
        message: str('Optional commit message; a short default is used when omitted'),
        repo: str('Optional destination as owner/repo; defaults to the selected preset or origin'),
        sourceBranch: str('Optional local branch; defaults to the current branch'),
        targetBranch: str('Optional remote branch name; defaults to the source branch'),
        createTarget: { type: 'boolean', description: 'Require a new remote branch; reject an existing branch' },
        commitChanges: { type: 'boolean', description: 'Commit local changes before pushing (defaults to true when pushing the checked-out branch)' },
        confirmed: { type: 'boolean', description: 'Pass true ONLY after asking the user in the AI chat and receiving explicit confirmation. Omit/false to get the summary to ask about.' },
      },
    },
    mutating: true,
    promptExample: '{"action": "github_push", "message": "Fix the login redirect"}',
  },
  {
    name: 'github_release',
    description:
      'Publish a GitHub Release with installer attachments through the GitHub plugin — the ONLY way releases are published, via GitHub CLI (gh), with a progress bar in the AI conversation area and NO popup dialogs. ' +
      'Call after a build produced the installers (dmg/exe/AppImage/…) in release/ or dist/ ("files" auto-detected when omitted). ' +
      'Every release is confirmed in the AI conversation itself: first call without confirmed to get the repo/tag/attachment summary, ask the user directly in chat whether the repo and release are right and whether to upload, and end your turn. ' +
      'Only after the user explicitly agrees in chat, call again with confirmed=true (and adjusted tag/repo/files if corrected). ' +
      'Write Markdown release notes in notes using verified changes, and use the returned result to report the outcome.',
    parameters: {
      type: 'object',
      properties: {
        tag: str('Release tag, e.g. "v2.4.8"'),
        name: str('Optional release title; defaults to the tag'),
        notes: str('Optional release notes (markdown changelog)'),
        target: str('Optional branch or commit to tag; defaults to "main"'),
        repo: str('Optional owner/repo; defaults to the repository configured in Settings → Plugins (GitHub sync)'),
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional absolute paths of the installer files to attach; auto-detected from the build output when omitted',
        },
        draft: { type: 'boolean', description: 'Optional: keep the release as a draft (default false)' },
        prerelease: { type: 'boolean', description: 'Optional: mark as pre-release (default false)' },
        confirmed: { type: 'boolean', description: 'Pass true ONLY after asking the user in the AI chat and receiving explicit confirmation. Omit/false to get the summary to ask about.' },
      },
      required: ['tag'],
    },
    mutating: true,
    promptExample: '{"action": "github_release", "tag": "v2.4.8", "notes": "Bug fixes and performance improvements."}',
  },
  {
    name: 'github_pr_reply',
    description:
      'Automatically reply to GitHub pull requests (or issues) through the GitHub plugin, posting directly without popup confirmations. ' +
      'When body is omitted, an AI-generated contextual reply (with template fallback) is written from the thread and recent comments and sanitized for secrets. ' +
      'When number is omitted, replies to open pull requests that have new activity or have not been handled yet.',
    parameters: {
      type: 'object',
      properties: {
        repo: str('Optional owner/repo; defaults to the repository configured in the GitHub plugin'),
        number: { type: 'integer', description: 'Optional specific PR/issue number to reply to; omit for open PRs with new activity' },
        body: str('Optional reply text to post verbatim (sanitized); omit to auto-generate with AI'),
        language: { type: 'string', enum: ['auto', 'zh', 'en'], description: 'Optional reply language hint (default auto)' },
      },
    },
    mutating: true,
    promptExample: '{"action": "github_pr_reply", "repo": "owner/repo", "number": 12}',
  },
  {
    name: 'generate_image',
    description:
      'Generate an image using the user configured image generation model (e.g. DALL-E 3, FLUX, Stable Diffusion). ' +
      'Creates images based on the provided visual prompt, optional aspect ratio and style. ' +
      'Returns the generated image preview directly in the conversation.',
    parameters: {
      type: 'object',
      properties: {
        prompt: str('Detailed visual description of the image to generate'),
        aspect_ratio: {
          type: 'string',
          description: 'Image aspect ratio: 1:1 (square), 16:9 (landscape), 9:16 (portrait/story), 4:3 (standard), 3:4 (tall portrait)',
          enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        },
        style: {
          type: 'string',
          description:
            'Optional art style preset id. Use exactly one of: "photorealistic", "anime", "cyberpunk", "pixar_3d", "ink_wash", "oil_painting", "fantasy", "minimalist", "pixel_art", "scifi"',
        },
        negative_prompt: str('Optional negative prompt describing visual elements to avoid'),
      },
      required: ['prompt'],
    },
    promptExample: '{"action": "generate_image", "prompt": "A serene mountain lake at dawn with reflection of snow peaks, cinematic lighting", "aspect_ratio": "16:9"}',
  },
  {
    name: 'auto_screenshot',
    description:
      'Capture a new image of the live window, preview or display only when the user asks for a live capture. For existing files use view_image. Images already attached to a message can be inspected directly.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Capture target: "auto" (app window or screen), "window" (ConeCode app window), "preview" (embedded preview webview), or "screen" (full display)',
          enum: ['auto', 'window', 'preview', 'screen'],
        },
        label: str('Short label identifying the modified UI location or view being inspected (e.g. "settings-plugins", "header-bar")'),
        delay_ms: { type: 'integer', description: 'Optional wait in milliseconds before capturing (0–3000)' },
      },
    },
    promptExample: '{"action": "auto_screenshot", "target": "auto", "label": "settings-plugins"}',
  },
];

/** Tools withheld in Plan Mode (read-only investigation). */
export const MUTATING_TOOLS = new Set(BUILTIN_TOOLS.filter((tl) => tl.mutating).map((tl) => tl.name));

/** Exact Plan Mode allowlist, shared by schema filtering and the executor gate. */
export const PLAN_MODE_TOOLS = new Set([
  'plugin_list', 'credential_list',
  'read_file', 'view_image', 'list_dir', 'search', 'glob', 'system_info', 'perf_snapshot', 'perf_monitor', 'perf_inspect', 'cost_snapshot', 'background_status', 'git_status', 'git_diff',
  'web_fetch', 'web_search', 'use_skill', 'spawn_agent', 'generate_image', 'auto_screenshot', 'memory_search',
]);

// ---------------------------------------------------------------------------
// MCP tools — exposed as first-class functions so the model calls them with a
// real schema instead of guessing arguments for a generic mcp_call.
// ---------------------------------------------------------------------------

const MCP_PREFIX = 'mcp__';
const MAX_TOOL_NAME_LENGTH = 64;

export interface McpToolInfo {
  server: string;
  name: string;
  description?: string;
  inputSchema?: any;
}

function shortToolHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(7, '0').slice(0, 7);
}

/**
 * Encode server+tool into one function name. Tool names must match
 * ^[a-zA-Z0-9_-]{1,64}$ for OpenAI/Anthropic, so unsupported characters are
 * replaced — decodeMcpToolName resolves back through the live tool list rather
 * than by string surgery, so the mangling is safe.
 */
export function encodeMcpToolName(server: string, tool: string): string {
  const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeServer = safe(server);
  const safeTool = safe(tool);
  const base = `${MCP_PREFIX}${safeServer}__${safeTool}`;
  // Sanitising punctuation can make distinct names collide, and long MCP names
  // can make providers reject the ENTIRE tool list. Add a stable suffix whenever
  // information was lost, and cap the final name to the common 64-char limit.
  if (base.length <= MAX_TOOL_NAME_LENGTH && safeServer === server && safeTool === tool) return base;
  const suffix = `__${shortToolHash(`${server}\0${tool}`)}`;
  const prefix = base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length).replace(/_+$/, '');
  return `${prefix}${suffix}`;
}

/** Resolve an encoded name back to its server/tool via the connected tool list. */
export function decodeMcpToolName(
  encoded: string,
  mcpTools: McpToolInfo[],
): { server: string; tool: string } | null {
  if (!encoded.startsWith(MCP_PREFIX)) return null;
  for (const tl of mcpTools) {
    if (encodeMcpToolName(tl.server, tl.name) === encoded) return { server: tl.server, tool: tl.name };
  }
  // Encoding is deliberately lossy and may include a hash. If the live list no
  // longer contains this function, guessing could dispatch to the wrong server.
  return null;
}

function mcpToolDefinition(tl: McpToolInfo): ToolDefinition {
  const schema = tl.inputSchema && typeof tl.inputSchema === 'object' ? tl.inputSchema : null;
  return {
    name: encodeMcpToolName(tl.server, tl.name),
    description: `[MCP ${tl.server}] ${tl.description || tl.name}`,
    parameters: {
      type: 'object',
      properties: (schema?.properties as Record<string, JsonSchema>) || {},
      ...(Array.isArray(schema?.required) ? { required: schema.required as string[] } : {}),
    },
    // MCP tools can do anything; treat them as mutating so Plan Mode stays read-only.
    mutating: true,
  };
}

/**
 * The toolset for one turn: built-ins (minus mutating ones in Plan Mode) plus
 * every connected MCP tool.
 */
/** The built-in browser's tools, only useful once there's a project to preview. */
const PAGE_TOOLS = new Set(['page_navigate', 'page_snapshot', 'page_click', 'page_fill', 'page_eval', 'page_console']);

/** Tools allowed in Chat mode (strictly conversation, web Q&A, system diagnostics, and image generation). */
export const CHAT_MODE_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'perf_snapshot',
  'system_info',
  'generate_image',
]);

export const DELEGATION_TOOLS: ReadonlySet<string> = new Set(['spawn_agent', 'run_background']);

export function buildToolset(
  opts: {
    planMode?: boolean;
    mcpTools?: McpToolInfo[];
    computerControl?: boolean;
    costLock?: boolean;
    projectOpen?: boolean;
    isChatMode?: boolean;
    disabledPlugins?: string[];
    delegatedWorker?: boolean;
  } = {},
): ToolDefinition[] {
  const hidden = new Set(opts.disabledPlugins?.flatMap(id => id === 'aegis-search' ? [] : PLUGIN_TOOLS[id] ?? []));

  const availableBuiltins = BUILTIN_TOOLS.filter((tool) =>
    !hidden.has(tool.name) && !(opts.delegatedWorker && (DELEGATION_TOOLS.has(tool.name) || tool.name.startsWith('ui_'))),
  );

  if (opts.isChatMode) {
    // In Chat Mode, chat is strictly for conversation and technical Q&A.
    // Workspace read/write/exec tools are excluded.
    return availableBuiltins
      .filter((tl) => CHAT_MODE_TOOLS.has(tl.name));
  }

  const builtins = (opts.planMode ? availableBuiltins.filter((tl) => PLAN_MODE_TOOLS.has(tl.name)) : availableBuiltins)
    // Driving the screen is opt-in. While it's off the tool isn't advertised at
    // all — offering it would spend tokens on every turn and invite the model to
    // attempt something that can only fail.
    .filter((tl) => tl.name !== 'computer' || opts.computerControl === true)
    .filter((tl) => tl.name !== 'cost_snapshot' || opts.costLock === true)
    // Same reasoning for the page tools: with no folder open there is nothing to
    // preview, so they'd be six tools of pure overhead on every request.
    .filter((tl) => !PAGE_TOOLS.has(tl.name) || opts.projectOpen === true);
  const mcp = new Map<string, ToolDefinition>();
  if (!opts.planMode) {
    for (const tool of opts.mcpTools || []) {
      const definition = mcpToolDefinition(tool);
      // Duplicate declarations make several providers reject the request.
      if (!mcp.has(definition.name)) mcp.set(definition.name, definition);
    }
  }
  // Discovery order can change when the same servers reconnect. Keep the
  // provider's tool prefix stable when the tool catalog itself is unchanged.
  return [...builtins, ...[...mcp.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)];
}

// ---------------------------------------------------------------------------
// Provider wire formats.
// ---------------------------------------------------------------------------

export function toOpenAITools(tools: ToolDefinition[]): any[] {
  return tools.map((tl) => ({
    type: 'function',
    function: { name: tl.name, description: tl.description, parameters: tl.parameters },
  }));
}

export function toAnthropicTools(tools: ToolDefinition[]): any[] {
  return tools.map((tl) => ({
    name: tl.name,
    description: tl.description,
    input_schema: tl.parameters,
  }));
}

/**
 * Gemini accepts an OpenAPI-subset schema and REJECTS unknown keys (notably
 * `additionalProperties`, `$schema`, `default`), so the schema is rebuilt with
 * only the fields it understands. An empty `properties` object is dropped too —
 * Gemini rejects a parameterless function that still declares `properties: {}`.
 */
function toGeminiSchema(schema: JsonSchema): any {
  const out: any = { type: schema.type };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.properties && Object.keys(schema.properties).length) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v as JsonSchema)]),
    );
    if (schema.required?.length) out.required = schema.required;
  }
  return out;
}

export function toGeminiTools(tools: ToolDefinition[]): any[] {
  return [
    {
      functionDeclarations: tools.map((tl) => {
        const params = toGeminiSchema(tl.parameters);
        const decl: any = { name: tl.name, description: tl.description };
        // Only send parameters when the tool actually takes some.
        if (params.properties) decl.parameters = params;
        return decl;
      }),
    },
  ];
}

// ---------------------------------------------------------------------------
// Validation.
// ---------------------------------------------------------------------------

const BUILTIN_BY_NAME = new Map(BUILTIN_TOOLS.map((tl) => [tl.name, tl]));

/**
 * Check a tool call's arguments against the declared schema. Returns an error
 * message to hand back to the model, or null when the call is usable. Only
 * required-field presence and obvious type mismatches are checked — the goal is
 * to turn a malformed call into a correctable error instead of a confusing
 * downstream failure ("Could not read file undefined").
 */
export function validateToolArgs(name: string, args: Record<string, any>): string | null {
  // Prompt mode exposes this generic envelope; native mode exposes each MCP tool
  // directly and lets its server perform the schema validation.
  if (name === 'mcp_call') {
    const missing = ['server', 'tool'].filter((key) => typeof args?.[key] !== 'string' || !args[key].trim());
    return missing.length
      ? `Error: tool "mcp_call" is missing required argument(s): ${missing.join(', ')}. Call it again with those set.`
      : null;
  }
  const def = BUILTIN_BY_NAME.get(name);
  if (!def) return null; // MCP tools are validated by their own server.
  const invalid = validateSchemaValue(name, def.parameters, args, 'arguments');
  if (invalid) return invalid;
  // edit_file's requirements are conditional: either a precise old/new pair or a
  // whole-file content rewrite, which no JSON Schema `required` list can express.
  if (name === 'edit_file' && args.content == null && (args.old == null || args.new == null)) {
    return 'Error: edit_file needs either "old" AND "new" (precise replace) or "content" (whole-file rewrite).';
  }
  return null;
}

function validateSchemaValue(name: string, schema: JsonSchema, value: any, path: string): string | null {
  const actual = Array.isArray(value) ? 'array' : (value === null ? 'null' : typeof value);
  const expected = schema.type;
  const typeMatches = expected === 'integer'
    ? typeof value === 'number' && Number.isInteger(value)
    : expected === 'number'
      ? typeof value === 'number' && Number.isFinite(value)
      : expected === 'object'
        ? !!value && typeof value === 'object' && !Array.isArray(value)
        : actual === expected;
  if (!typeMatches) {
    return `Error: tool "${name}" ${path} must be ${expected === 'integer' ? 'an integer' : `a${expected === 'array' || expected === 'object' ? 'n' : ''} ${expected}`}.`;
  }
  if (schema.enum?.length && !schema.enum.includes(value)) {
    return `Error: tool "${name}" ${path} must be one of: ${schema.enum.join(', ')}.`;
  }
  if (expected === 'object') {
    const missing = (schema.required || []).filter(
      (key) => value[key] === undefined || value[key] === null || value[key] === '',
    );
    if (missing.length) {
      return `Error: tool "${name}" is missing required argument(s): ${missing.map((key) => path === 'arguments' ? key : `${path}.${key}`).join(', ')}. Call it again with those set.`;
    }
    for (const [key, child] of Object.entries(schema.properties || {})) {
      if (value[key] === undefined || value[key] === null) continue;
      const invalid = validateSchemaValue(name, child, value[key], path === 'arguments' ? `argument "${key}"` : `${path}.${key}`);
      if (invalid) return invalid;
    }
  }
  if (expected === 'array' && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const invalid = validateSchemaValue(name, schema.items, value[i], `${path}[${i}]`);
      if (invalid) return invalid;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Prompt fallback.
// ---------------------------------------------------------------------------

/** The executor and history reader must agree on the index of every fenced call. */
export function parsePromptToolCalls(content: string): { name: string; arguments: Record<string, any> }[] {
  const calls: { name: string; arguments: Record<string, any> }[] = [];
  for (const block of content.matchAll(/```json\b[ \t]*\r?\n?([\s\S]*?)\r?\n?```/gi)) {
    try {
      const value = JSON.parse(block[1].trim());
      if (value && typeof value.action === 'string') {
        const { action: name, ...args } = value;
        calls.push({ name, arguments: args });
      }
    } catch { /* Incomplete or illustrative JSON does not form a call. */ }
  }
  return calls;
}

export function toolActionLabel(action: {
  action: string; prompt?: string; path?: string; oldPath?: string; srcPath?: string; command?: string;
  name?: string; url?: string; query?: string; id?: string; tool?: string; operation?: string;
}): string {
  if (action.action === 'plugin_call') return `${action.id}.${action.operation}`.slice(0, 160);
  const raw = action.prompt || action.path || action.oldPath || action.srcPath || action.command || action.name
    || action.url || action.query || action.id || action.tool || action.action;
  return raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
}

/** Render the catalog as the numbered ```json action list for prompt mode. */
export function renderPromptToolList(tools: ToolDefinition[] = BUILTIN_TOOLS): string {
  return tools
    .filter((tl) => tl.promptExample)
    .map((tl) => `${tl.name} — ${tl.description}\n   ${tl.promptExample}`)
    .join('\n');
}
