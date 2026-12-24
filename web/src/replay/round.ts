// The one round the static page replays: the public BSC testnet run filmed in the demo video.
import type { Hex } from "../ticket.ts";

export const TXS = {
  joinPolicy: "0x7e20d704dcaf7f3184cc54850926c4c3978b5218257986459bd5cb63b75bd4ea",
  joinViewingKey: "0x33065b9ec0cac1b5325a9445b71495fec3ecbb8a3ffd616dc497ea21a0d6a58f",
  deposit: "0xc50b3e6b3b4e94c7230462be9873002935d6a664fb5d5852b9d89ee2b86d63e4",
  screen: "0xc483b47dd281bc8b0a3c42403050fe3e84780f97679cbf6921529aee53282b61",
  payment: "0x493831fa786258a4abae83273dff785c71f0d08813074a63187a86cfd7dc6fa5",
  hostPolicy: "0x0092185674d887e198f562e5e2b03c8452f08e30edf3fe6ca3905a07d199567c",
  hostViewingKey: "0x71e2093e80aca55777099aeb8b0a3af4c6f72f8cf0b54768f689eb1ad166554c",
  cashout: "0xb13bbd2508f9be5bf3aa16c95f4d74adc36e9d2d5a506d54f20a3bbe80207243",
  /** From the end-to-end run of the same deployment: two ticket notes withdrawn in one transaction. */
  twoTickets: "0x9de8b90a98774f223819310d47a2ecc7ca0b93abadb888eee22a1f176ca32cf4",
} as const satisfies Record<string, Hex>;
export type TxName = keyof typeof TXS;
