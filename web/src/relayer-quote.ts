// The SDK asks every configured relayer for a quote before proving. The demo relayer charges nothing.
// Shared by the local stack (stack/stack.ts) and the chain in a browser tab (tab/backend.ts).
const asset = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export function freeQuote(path: string, data: any, relayer: string): unknown {
  const expiration = Date.now() + 600_000;
  if (path === "/relayer/v1/quote/evm/97/transfer") return { txCost: "0", gasPrice: "0", feeAmount: "0",
    feeCommitment: { data: "0x00", asset, expiration, feeAmount: "0", signedRelayerCommitment: "0x00" } };
  // Withdrawals are self-submitted by the host, but the SDK still wants a quote to prepare one.
  if (path === "/relayer/v1/quote/evm/97/receive") {
    const amount = String(BigInt(data.amount ?? 0));
    return { txCost: "0", gasPrice: "0", feeAmount: "0", amountSent: amount, amountReceived: amount,
      feeCommitment: { asset, feeAmount: "0", data: "0x00", expiration, signedRelayerCommitment: "0x00",
        recipient: data.recipient ?? data.recipientAddress ?? relayer, amountSent: amount, amountReceived: amount, extraGas: false } };
  }
  return undefined;
}
