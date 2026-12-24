---
"executor": minor
---

Add scripts: `execute` code saved under a name, with a description and an input schema. Agents create, edit, list, read, delete and run them over MCP, and call them from code as `tools.scripts.<name>(args)`. A script's tool calls follow the same policies and approvals as `execute`. The console lists saved scripts and can delete them.
