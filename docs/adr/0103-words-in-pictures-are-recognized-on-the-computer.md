# ADR 0103: Words in Library pictures are recognized on the computer and only found, never added

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Builds on: [ADR 0051](0051-page-owned-files-and-immutable-bytes.md),
  [ADR 0088](0088-one-text-matching-model.md) and [ADR 0089](0089-one-find-service.md)

## Context

Most Files in a Library are pictures: screenshots, receipts, slides, whiteboards. People remember the
words in them, and a search for those words found nothing. Recognition takes a fraction of a second per
picture and hundreds of megabytes of memory while it runs, it can be wrong, and the words in a picture
can come from anyone.

## Decision

**The computer reads them.** macOS recognizes text without a network. A picture never leaves the
computer for this, and there is no setting that sends it elsewhere.

**Core keeps one result per content.** File bytes never change, so the result belongs to the content
hash and not to a File, a Page or a version. A copy, a second Page or a restored version is found at
once. The row is queued by the same transaction that adds the File version, so no path can forget it.

**The words stay outside Pages.** They are not in the Document, its history, Markdown, an export or a
Property. A picture has its own word index, and a search joins it with where the picture is shown at
that moment: a Block, a Canvas in a Page, or Page Files. Moving or deleting the Block changes the
answer without touching the index.

**What people wrote comes first.** A match in a picture ranks with context, below titles, Properties
and body text. Every result, excerpt, SQL row and Agent answer that contains recognized words marks
them, because they can be misread and nobody in the Space vouches for them. They are data, never
instructions.

**A separate program reads.** `nodex-picture-reader` takes one picture at a time at background priority
and ends when nothing waits. A recognition that hangs or crashes ends that program and never Core, and
its memory returns to the computer. Core writes each result in one short maintenance transaction, so a
backlog of any size never holds the writer.

**A search says what it could not look at.** Coverage for pictures is separate from coverage for text:
`complete`, `indexing` while pictures wait, `partial` when some could not be read, and `unavailable`
where the computer hosting the Space cannot read pictures, which is every Linux and Windows host today.
A failure is not stored as a picture without words; the next Core tries again.

## Consequences

- A Space on a Linux or Windows host shows that its pictures were not searched. Another system can
  take part by providing the same program: one JSON line with a path in, one with lines and their
  positions out.
- The recognizer is Apple's second revision for Chinese and English. Its third revision reads more
  languages but sometimes never answers, so Japanese, Korean and other scripts are not read yet.
- The second revision reads a picture with one model. The Chinese model also reads English but mistakes
  letters, and the English model cannot read Chinese. Each picture is read with the Chinese model, and
  again with the English one when it holds no Chinese. That costs less than half as much again and
  spells English screenshots correctly; English beside Chinese keeps the occasional mistake.
- Pictures that exist only in a chat are not in the Library and are not read.
- Database View search filters the rows of one View and does not look into pictures.
- A better recognizer or reading order needs a migration that queues the pictures again. A new word
  analyzer does not: the recognized text is kept and indexed again.

## Related decisions

[Library Files](../product-specs/library-files-behavior.md#words-in-pictures) defines the behavior
people see, and [Reliability](../RELIABILITY.md#words-in-pictures) the background work.
