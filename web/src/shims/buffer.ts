// circomlibjs (via blake-hash) expects Node's Buffer as a global. Must be imported before the SDK.
import { Buffer } from "buffer";
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
