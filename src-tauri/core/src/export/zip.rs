//! A zip written to memory: what a Word document is, and all it needs.
//!
//! Deflated entries, UTF-8 names, a fixed 1980-01-01 timestamp (a document's
//! own dates are in `docProps/core.xml`, not on its parts). No ZIP64: a part
//! over 4 GiB is refused rather than written wrong.

const LOCAL_HEADER: u32 = 0x0403_4b50;
const CENTRAL_HEADER: u32 = 0x0201_4b50;
const END_OF_CENTRAL_DIRECTORY: u32 = 0x0605_4b50;
/// Bit 11: the names are UTF-8.
const UTF8_NAMES: u16 = 0x0800;
const DEFLATE: u16 = 8;
/// 1980-01-01, the first day a DOS date can say.
const DOS_DATE: u16 = (1 << 5) | 1;

fn size(value: usize) -> Result<u32, String> {
    u32::try_from(value)
        .map_err(|_| "storage_failed:a part of this document is too large".to_owned())
}

/// The entries, in order, as one zip.
pub fn zip(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let compressed = miniz_oxide::deflate::compress_to_vec(data, 6);
        let crc = crc32fast::hash(data);
        let offset = size(out.len())?;
        let name_length = u16::try_from(name.len())
            .map_err(|_| "storage_failed:a part name is too long".to_owned())?;
        let header = |out: &mut Vec<u8>, signature: u32| -> Result<(), String> {
            out.extend_from_slice(&signature.to_le_bytes());
            if signature == CENTRAL_HEADER {
                out.extend_from_slice(&20u16.to_le_bytes()); // made by
            }
            out.extend_from_slice(&20u16.to_le_bytes()); // needed to extract
            out.extend_from_slice(&UTF8_NAMES.to_le_bytes());
            out.extend_from_slice(&DEFLATE.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // time
            out.extend_from_slice(&DOS_DATE.to_le_bytes());
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size(compressed.len())?.to_le_bytes());
            out.extend_from_slice(&size(data.len())?.to_le_bytes());
            out.extend_from_slice(&name_length.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra
            if signature == CENTRAL_HEADER {
                out.extend_from_slice(&0u16.to_le_bytes()); // comment
                out.extend_from_slice(&0u16.to_le_bytes()); // disk
                out.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
                out.extend_from_slice(&0u32.to_le_bytes()); // external attributes
                out.extend_from_slice(&offset.to_le_bytes());
            }
            out.extend_from_slice(name.as_bytes());
            Ok(())
        };
        header(&mut out, LOCAL_HEADER)?;
        out.extend_from_slice(&compressed);
        header(&mut central, CENTRAL_HEADER)?;
    }
    let count = u16::try_from(entries.len())
        .map_err(|_| "storage_failed:this document has too many parts".to_owned())?;
    let directory_offset = size(out.len())?;
    let directory_size = size(central.len())?;
    out.extend_from_slice(&central);
    out.extend_from_slice(&END_OF_CENTRAL_DIRECTORY.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // this disk
    out.extend_from_slice(&0u16.to_le_bytes()); // directory's disk
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&directory_size.to_le_bytes());
    out.extend_from_slice(&directory_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment
    Ok(out)
}
