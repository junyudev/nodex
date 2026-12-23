The context ring in Claude Code chats now fills up as automatic compaction approaches. Claude Code
compacts most chats on 1M models near 400K tokens, but the ring still measured against the full 1M,
so a chat could compact while it looked barely a third full. It now uses the window Claude Code
reports for that chat, including an auto-compact size you set yourself.
