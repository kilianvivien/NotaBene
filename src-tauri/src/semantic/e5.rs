//! multilingual-e5-small, run on this Mac in a process of its own. The model
//! takes several hundred megabytes while it is open, and a process gives all
//! of it back when it ends. The process reads texts on standard input and
//! writes vectors, as the Swift helper does for Apple's models.
use super::{download, Batch};
use notabene_store::db::semantic::{Embedding, ANY_LANGUAGE, E5};
use std::io::{BufRead, Read, Write};
use std::path::Path;
use tokenizers::{Tokenizer, TruncationParams};
use tract_onnx::prelude::*;

pub const FLAG: &str = "--search-model";
const DIMENSIONS: usize = 384;
const MAX_TOKENS: usize = 512;
const MAX_LINE: u64 = 262_144;

type Run = Box<dyn Fn(&[i64]) -> TractResult<Vec<f32>> + Send + Sync>;

pub(super) struct Reader {
    tokenizer: Tokenizer,
    run: Run,
}

impl Reader {
    pub(super) fn open(dir: &Path) -> Result<Self, String> {
        let mut tokenizer =
            Tokenizer::from_file(dir.join(download::TOKENIZER.name)).map_err(|e| e.to_string())?;
        tokenizer.with_padding(None);
        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: MAX_TOKENS,
                ..Default::default()
            }))
            .map_err(|e| e.to_string())?;
        let run = load(&dir.join(download::MODEL.name)).map_err(|e| e.to_string())?;
        Ok(Self { tokenizer, run })
    }

    /// The model wants to know whether a text asks or answers, so each one
    /// already starts with `query: ` or `passage: `.
    pub(super) fn embed(&self, texts: &[&str]) -> Result<Vec<Option<Embedding>>, String> {
        texts
            .iter()
            .map(|text| {
                let tokens = self
                    .tokenizer
                    .encode(*text, true)
                    .map_err(|e| e.to_string())?;
                let ids: Vec<i64> = tokens.get_ids().iter().map(|id| i64::from(*id)).collect();
                if ids.is_empty() {
                    return Ok(None);
                }
                let sum = (self.run)(&ids).map_err(|e| e.to_string())?;
                Ok(super::unit(sum).map(|vector| Embedding {
                    language: ANY_LANGUAGE.into(),
                    vector,
                }))
            })
            .collect()
    }
}

fn load(path: &Path) -> TractResult<Run> {
    let model = tract_onnx::onnx()
        .model_for_path(path)?
        .into_optimized()?
        .into_runnable()?;
    Ok(Box::new(move |ids| {
        let row = |values: Vec<i64>| -> TractResult<TValue> {
            let row = tract_ndarray::Array2::from_shape_vec((1, values.len()), values)?;
            Ok(row.into_tensor().into())
        };
        let length = ids.len();
        let output = model.run(tvec![
            row(ids.to_vec())?,
            row(vec![1; length])?,
            row(vec![0; length])?
        ])?;
        let states = output[0].to_plain_array_view::<f32>()?;
        if states.shape() != [1, length, DIMENSIONS] {
            Err(std::io::Error::other("unexpected model output"))?;
        }
        // The mean over the tokens. Its length does not matter: the caller
        // scales it to one.
        let mut sum = vec![0f32; DIMENSIONS];
        for token in states.index_axis(tract_ndarray::Axis(0), 0).outer_iter() {
            for (total, value) in sum.iter_mut().zip(token) {
                *total += value;
            }
        }
        Ok(sum)
    }))
}

/// The whole program, when NotaBene is started with `FLAG` and the folder the
/// model is in. Ends when its input does, so it cannot outlive NotaBene.
pub fn main(dir: Option<String>) -> i32 {
    let Some(dir) = dir else {
        eprintln!("usage: notabene {FLAG} <folder>");
        return 2;
    };
    let reader = match Reader::open(Path::new(&dir)) {
        Ok(reader) => reader,
        Err(error) => {
            eprintln!("the search model could not be opened: {error}");
            return 1;
        }
    };
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    loop {
        let mut line = Vec::new();
        match input.by_ref().take(MAX_LINE).read_until(b'\n', &mut line) {
            Ok(0) => return 0,
            Ok(_) if line.ends_with(b"\n") => (),
            _ => return 2,
        }
        let Ok(texts) = serde_json::from_slice::<Vec<String>>(&line) else {
            return 2;
        };
        let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
        let Ok(vectors) = reader.embed(&texts) else {
            return 1;
        };
        let batch = Batch {
            model: E5.into(),
            vectors,
        };
        let Ok(mut line) = serde_json::to_vec(&batch) else {
            return 1;
        };
        line.push(b'\n');
        if output
            .write_all(&line)
            .and_then(|()| output.flush())
            .is_err()
        {
            return 0;
        }
    }
}
