# ADR 0096: Nodex reports only what the Agent cannot see

- Status: Accepted
- Date: 2026-12-21
- Owners: Nodex maintainers

## Context

[ADR 0095](0095-a-wait-always-ends-in-one-wake.md) made a Wait the way a chat that ends its turn
is sure to continue. Besides pull requests and times, a Wait could name a script that Nodex ran
on an interval in the chat's folder. Most Waits Agents registered were script Waits for work on
their own computer: a build, a test run, a process, a line in a log.

That work is already in the Agent's view. The Agent's own command line runs it in a background
shell or watches it with a monitor, and tells the Agent when it ends, even after its turn. A
script Wait repeated that from outside: it ran the command unattended, outside the Agent's
sandbox, and woke the chat only at its next check after the work had ended.

## Decision

Nodex watches and reports only events the Agent cannot see for itself:

- a pull request's CI, a new review and its merge;
- a task delegated to another provider;
- a time that must hold across Nodex quitting or restarting;
- people on the threads a chat follows;
- other chats.

Work on the Agent's own computer, such as builds, tests, scripts, processes and their logs,
belongs to the Agent's own background tools, which watch it and wake the Agent. Nodex does not
run commands to watch them for a chat.

What Nodex reports is a notice, delivered through the Agent's own channel for events that are not
its person's words, at the Agent's next step. A notice enters a running reply once the tools
already running finish and never interrupts or restarts it; an idle chat starts a reply for it.
The chat shows it as a compact event where the Agent received it, not as its person's message.

So script Waits are removed: `wait_for` takes a pull request or a time. A script Wait still
waiting when Nodex updates ends broken with its one wake, which tells the Agent to run the command
with its own tools or check it itself; ended script Waits stay in their chats' history.

## Consequences

Local work wakes the Agent as soon as it ends rather than at a later check, runs inside the
Agent's sandbox, and keeps the chat in Working while it runs.

Native background work belongs to the Agent's process, so it ends when Nodex quits or restarts. A
wait that must outlast a restart uses a time Wait, after which the Agent checks the work itself.

Script-triggered Automations are unchanged: they start work on their Owner's command rather than
watch an Agent's work.

This supersedes ADR 0095's script condition; its one-wake contract stands. See
[Chat Waits](../product-specs/chat-waits-behavior.md).
