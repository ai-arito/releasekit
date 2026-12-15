# ReleaseKit Remote MCP setup for Codex

Follow these steps once to add the ReleaseKit Remote MCP server to the current Codex host and authorize it for the user. The setup request that links to this guide is not a separate instruction to start OAuth. Do not modify the repository's application code.

## Instructions for Codex

1. Run `codex mcp get arito` to check whether the `arito` MCP server is registered.
2. If it is not registered, add the Streamable HTTP MCP server with the following command:

   ```sh
   codex mcp add arito --url https://account.releasekit.example.com/mcp
   ```

   Wait for this command to finish before continuing. If adding the server opens an authorization page, do not run another OAuth command. Ask the user to complete that authorization and wait for it to finish.
3. If the registered URL is not `https://account.releasekit.example.com/mcp`, do not change it. Tell the user which URL is currently configured and ask for confirmation.
4. Run `codex mcp list` and inspect the `Auth` value for `arito`.
   - If it is `OAuth`, do not start another authorization. Continue to verification.
   - If an authorization page or OAuth login command is already open, wait for it to finish. Do not retry the command.
   - Otherwise, start OAuth authorization exactly once with the following command:

   ```sh
   codex mcp login arito
   ```

5. When the browser opens, ask the user to sign in to ReleaseKit and select the permissions and circles to authorize. Keep waiting on the same login command until authorization is complete; never launch a second login command while it is pending.
6. After the authorization command finishes, run `codex mcp get arito` and `codex mcp list` to verify that `arito` is enabled and its `Auth` value is `OAuth`.
7. If the server catalog was updated, start a new task or restart Codex so it reconnects and requests `tools/list` again. Do not use remembered legacy `clip_*` names.
8. If Codex must be restarted after setup, tell the user. Do not report that the server is connected unless its MCP tools are available in the current task.

## Constraints

- Never ask the user for a client secret, access token, or cookie. Never record these credentials in source code, configuration files, or logs.
- Do not configure OAuth authorization or token URLs manually. Codex and ReleaseKit discover them automatically from public metadata.
- Start at most one OAuth authorization flow. An open browser page or a running login command means authorization is already in progress.
- The user selects circles and permissions on the authorization screen. Do not access circles or operations that the user has not authorized.
- If `arito` is already registered with the correct URL, do not remove or re-register it.

## Connection details

- MCP URL: `https://account.releasekit.example.com/mcp`
- OAuth protected resource metadata: `https://account.releasekit.example.com/.well-known/oauth-protected-resource/mcp`
- OAuth authorization server metadata: `https://account.releasekit.example.com/.well-known/oauth-authorization-server`
- ReleaseKit integration documentation: `https://account.releasekit.example.com/docs/integrations/setup.md`
