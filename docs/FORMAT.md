# RPF7 layout used by this library

All numbers are little-endian. Only unencrypted (`OPEN`, or `0`) archives are handled.

```
0x00  u32  magic            0x52504637  (bytes "7FPR" in the file)
0x04  u32  entryCount
0x08  u32  namesLength      multiple of 16
0x0C  u32  encryption       0x4E45504F = OPEN (supported), 0 = none (supported),
                            0x0FFFFFF9 = AES, 0x0FEFFFFF = NG (not supported)
0x10       entry table      entryCount * 16 bytes
...        names table      namesLength bytes, NUL-terminated strings
...        file data        starts at the next 512-byte boundary; offsets are in 512-byte blocks
```

Entry kind is decided by the `u32` at entry offset `+4`:

| kind | layout |
|---|---|
| directory (`== 0x7FFFFF00`) | `u32 nameOffset, u32 0x7FFFFF00, u32 firstChild, u32 childCount` |
| binary file (bit 31 clear) | `u16 nameOffset, u24 storedSize, u24 offsetBlocks, u32 size, u32 encryption`; `storedSize == 0` means stored uncompressed (length = `size`), otherwise raw deflate |
| resource file (bit 31 set) | `u16 nameOffset, u24 storedSize, u24 (offsetBlocks \| 0x800000), u32 systemFlags, u32 graphicsFlags`; data = 16-byte `RSC7` header + raw deflate |

`RSC7` header: `u32 0x37435352, u32 version, u32 systemFlags, u32 graphicsFlags`.

Entry 0 is the root directory. The children of a directory are contiguous in the table.

## Assumptions made by this implementation
These come from the public community description of the format and are **not yet confirmed against third-party archives**:
- The writer orders entries breadth-first, children sorted case-insensitively by name. The reader does not rely on any order.
- Nested `.rpf` files are stored uncompressed.
- Resource payloads are always raw deflate.
- The reader is strict: every entry must be reachable from the root exactly once.
- A resource whose 24-bit stored size is `0xFFFFFF` (the real size lives elsewhere) is rejected as unsupported.

If your archives violate any of these, please open an issue with a sample.
