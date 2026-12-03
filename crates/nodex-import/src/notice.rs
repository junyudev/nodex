use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::SourcePath;

/// Something that will not come across exactly. Notices are grouped by code, so a vault
/// with a thousand unresolved links reports one notice with a count and a few examples.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeCode {
    /// A link names a note the source does not have; it stays as its text.
    UnresolvedLink,
    /// An embed of something Nodex cannot show in place; it becomes a link.
    UnsupportedEmbed,
    /// A live query (Dataview, Tasks) is kept as code; it no longer runs.
    LiveQuery,
    /// Footnotes became a list at the end of their Page.
    Footnotes,
    /// Side-by-side columns were laid out one after another.
    ColumnsFlattened,
    /// A computed value (formula, rollup) was copied as it was at export time.
    ComputedValueCopied,
    /// A value type Nodex has no Property for (people, URL, email, phone) became text.
    PropertyBecameText,
    /// A relation pointed outside the import and was left out.
    RelationOutsideImport,
    /// Encrypted content cannot be read and was left as a placeholder.
    EncryptedContent,
    /// A file a note uses is missing from the source.
    MissingAttachment,
    /// A file is larger than one import copies and was left out.
    FileTooLarge,
    /// A note is larger than Nodex reads as text and was left out.
    NoteTooLarge,
    /// A file could not be read.
    UnreadableFile,
    /// A block Nodex has no equivalent for became plain text.
    UnsupportedBlock,
    /// A drawing could not be read and was left out.
    UnreadableDrawing,
    /// A Page icon or cover image was not kept.
    PageDecorationDropped,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct NoticeSample {
    /// Where the problem is in the source.
    pub path: SourcePath,
    /// The Page that will hold it, once a plan has allocated one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    /// The exact text involved, such as an unresolved link target.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Notice {
    pub code: NoticeCode,
    pub count: u32,
    /// At most [`Notices::SAMPLES`] examples, in source order.
    pub samples: Vec<NoticeSample>,
}

/// Collects notices while reading.
#[derive(Debug, Default)]
pub struct Notices {
    grouped: BTreeMap<NoticeCode, Notice>,
}

impl Notices {
    pub const SAMPLES: usize = 5;

    pub fn add(&mut self, code: NoticeCode, sample: NoticeSample) {
        let notice = self.grouped.entry(code).or_insert_with(|| Notice {
            code,
            count: 0,
            samples: Vec::new(),
        });
        notice.count = notice.count.saturating_add(1);
        if notice.samples.len() < Self::SAMPLES {
            notice.samples.push(sample);
        }
    }

    pub fn note(
        &mut self,
        code: NoticeCode,
        path: &SourcePath,
        page_id: Option<&str>,
        detail: Option<&str>,
    ) {
        self.add(
            code,
            NoticeSample {
                path: path.clone(),
                page_id: page_id.map(str::to_owned),
                detail: detail.map(str::to_owned),
            },
        );
    }

    pub fn into_vec(self) -> Vec<Notice> {
        self.grouped.into_values().collect()
    }
}
