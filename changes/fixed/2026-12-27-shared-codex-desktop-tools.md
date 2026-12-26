Having many Codex chats open takes far less memory. Codex chats now share one background process for
JavaScript, browser and app control instead of each starting its own, which had cost about 35 MB
per chat. Each chat keeps its own session, working folder and permissions.
