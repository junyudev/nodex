Claude Code chats no longer leave their plugins' background processes running after Nodex closes
them for being idle. Each one used to stay for up to eight hours, so a busy day could hold more than
a gigabyte of memory. In every Agent outside Codex, a plugin that runs on your computer now also
stops a minute after a chat starts if nothing has used it, and starts again when it is needed.
