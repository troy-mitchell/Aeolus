//! One private file per editor. Serialize compare-and-replace across clients.
use super::{App, Editor, Value};
use ratatui_textarea::CursorMove;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
struct Document {
    text: Vec<String>,
    recipient: Option<(String, Value)>,
    retry: Option<(String, Value)>,
}

fn editor(lines: Vec<String>) -> Editor {
    let mut area = Editor::new(lines);
    area.move_cursor(CursorMove::Bottom);
    area.move_cursor(CursorMove::End);
    area
}

fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && m.mode() & 0o077 == 0 => fs::read(path).map(Some),
        _ => Err(io::Error::other("unsafe draft file")),
    }
}

fn replace(path: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = file.write_all(data).and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

impl App {
    pub fn enable_drafts(&mut self, state: &Path) {
        self.drafts = Some(state.join("drafts"));
    }

    fn draft_path(&self) -> io::Result<Option<PathBuf>> {
        let Some(dir) = &self.drafts else {
            return Ok(None);
        };
        let id = self.current();
        if id.is_empty()
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(io::Error::other("invalid subject"));
        }
        let state = dir.parent().unwrap().symlink_metadata()?;
        if !state.is_dir() || state.mode() & 0o077 != 0 {
            return Err(io::Error::other("unsafe state directory"));
        }
        if let Err(e) = fs::DirBuilder::new().mode(0o700).create(dir)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let meta = dir.symlink_metadata()?;
        if !meta.is_dir() || meta.mode() & 0o077 != 0 || meta.uid() != state.uid() {
            return Err(io::Error::other("unsafe draft directory"));
        }
        Ok(Some(dir.join(format!("draft-{id}.json"))))
    }

    pub(super) fn restore(&mut self) -> io::Result<()> {
        let Some(path) = self.draft_path()? else {
            return Ok(());
        };
        let Some(bytes) = read(&path)? else {
            return Ok(());
        };
        let doc: Document = serde_json::from_slice(&bytes)?;
        if (!super::empty_text(&doc.text) && doc.recipient.is_none())
            || doc.retry.as_ref().is_some_and(|(_, body)| {
                body["requestId"]
                    .as_str()
                    .and_then(|s| uuid::Uuid::parse_str(s).ok())
                    .is_none()
            })
        {
            return Err(io::Error::other("invalid draft recipient or request ID"));
        }
        let draft = self.draft_mut();
        draft.text = editor(doc.text);
        draft.history = Default::default();
        draft.retry = doc.retry;
        draft.recipient = doc.recipient;
        draft.saved = Some(bytes);
        Ok(())
    }

    fn persist(&mut self, durable: bool) -> io::Result<()> {
        let Some(path) = self.draft_path()? else {
            return Ok(());
        };
        let draft = self.draft_mut();
        let mut next = None;
        if !draft.is_empty() {
            next = Some(serde_json::to_vec(&Document {
                text: draft.text.lines().to_vec(),
                recipient: draft.recipient.clone(),
                retry: draft.retry.clone(),
            })?);
        }
        let lock = File::open(path.parent().unwrap())?;
        lock.lock()?;
        let retired = path.with_extension("retired");
        if retired.try_exists()? {
            return Err(io::Error::other("conversation deleted"));
        }
        if read(&path)? != draft.saved {
            return Err(io::Error::other("draft changed in another client"));
        }
        if next != draft.saved {
            if let Some(data) = &next {
                replace(&path, data)?;
                // The daemon can retire this ID while a disconnected editor
                // is holding the local draft lock.
                if retired.try_exists()? {
                    let _ = fs::remove_file(&path);
                    return Err(io::Error::other("conversation deleted"));
                }
            } else {
                fs::remove_file(&path)?;
            }
            draft.saved = next;
        }
        if durable {
            if draft.saved.is_some() {
                File::open(&path)?.sync_all()?;
            }
            lock.sync_all()?;
            File::open(path.parent().unwrap().parent().unwrap())?.sync_all()?;
        }
        Ok(())
    }

    pub(super) fn autosave(&mut self) {
        self.draft_mut().save_error = None;
        if let Err(e) = self.persist(false) {
            self.info = format!("Draft not saved · {e}");
            self.draft_mut().save_error = Some(self.info.clone());
        }
    }

    pub(crate) fn save(&mut self) -> Result<(), String> {
        self.persist(true)
            .map_err(|e| format!("Draft not saved · {e}"))
    }
}

#[test]
fn failed_atomic_replace_removes_temporary_file() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir).unwrap();
    let target = dir.join("occupied");
    fs::create_dir(&target).unwrap();
    assert!(replace(&target, b"private").is_err());
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_retired_draft_cannot_be_recreated_by_an_offline_editor() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    let mut app = App::default();
    app.enable_drafts(&dir);
    app.open("main".into());
    app.open("example".into());
    let path = app.draft_path().unwrap().unwrap();
    fs::write(path.with_extension("retired"), []).unwrap();
    app.draft_mut().text.insert_str("Stale edit");
    assert!(app.save().unwrap_err().contains("deleted"));
    assert!(!path.exists());
    fs::remove_dir_all(dir).unwrap();
}
