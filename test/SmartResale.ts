import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseEther, keccak256, toHex, zeroAddress } from "viem";

const { viem, networkHelpers } = await network.create();
const PRICE = parseEther("0.01");
const FEE = PRICE * 300n / 10_000n;

async function setup() {
  const [admin, organizer, seller, buyer, scanner, outsider] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const ticket = await viem.deployContract("SecureTicket");
  await ticket.write.grantRole([await ticket.read.ORGANIZER_ROLE(), organizer.account.address]);
  const now = (await publicClient.getBlock()).timestamp;
  const startsAt = now + 600n;
  const endsAt = now + 1200n;
  await ticket.write.createPaidEvent(["Casablanca Live", 3n, PRICE, startsAt, endsAt], { account: organizer.account });
  await ticket.write.authorizeScanner([1n, scanner.account.address, true]);
  await ticket.write.buyTicket([1n], { account: seller.account, value: PRICE });
  const list = () => ticket.write.listForResale([1n], { account: seller.account });
  const purchase = (value = PRICE, listingId = 1n) => ticket.write.buyResale([1n, seller.account.address, listingId], { account: buyer.account, value });
  return { ticket, publicClient, admin, organizer, seller, buyer, scanner, outsider, startsAt, endsAt, list, purchase };
}

type Context = Awaited<ReturnType<typeof setup>>;
async function proof(c: Context, signer: Context["seller"], ownershipVersion: bigint, label: string) {
  const issuedAt = (await c.publicClient.getBlock()).timestamp;
  const expiresAt = issuedAt + 120n;
  const nonce = keccak256(toHex(label));
  const domain = { name: "SecureTicketX", version: "1", chainId: await c.publicClient.getChainId(), verifyingContract: c.ticket.address };
  const fields = [
    { name: "ticketId", type: "uint256" }, { name: "scanner", type: "address" },
    { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint256" },
    { name: "expiresAt", type: "uint256" }
  ] as const;
  const message = { ticketId: 1n, scanner: c.scanner.account.address, nonce, issuedAt, expiresAt };
  const signature = ownershipVersion === 0n
    ? await signer.signTypedData({ account: signer.account, domain, types: { CheckIn: fields }, primaryType: "CheckIn", message })
    : await signer.signTypedData({ account: signer.account, domain, types: { ResoldCheckIn: [...fields, { name: "ownershipVersion", type: "uint256" }] as const }, primaryType: "ResoldCheckIn", message: { ...message, ownershipVersion } });
  return [1n, nonce, issuedAt, expiresAt, signature] as const;
}

describe("SmartResale - Secure marketplace", () => {
  it("Transfers ownership, preserves escrow and credits 97/3", async () => {
    const c = await setup();
    await c.list();
    await c.purchase();
    assert.equal((await c.ticket.read.tickets([1n]))[1].toLowerCase(), c.buyer.account.address.toLowerCase());
    assert.equal(await c.ticket.read.hasTicket([1n, c.seller.account.address]), false);
    assert.equal(await c.ticket.read.hasTicket([1n, c.buyer.account.address]), true);
    assert.equal(await c.ticket.read.ticketCount(), 1n);
    assert.equal((await c.ticket.read.events([1n]))[2], 1n);
    assert.equal((await c.ticket.read.sales([1n]))[4], PRICE);
    assert.equal(await c.ticket.read.ownershipVersion([1n]), 1n);
    assert.equal((await c.ticket.read.resaleListings([1n]))[0], zeroAddress);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.seller.account.address]), PRICE - FEE);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.admin.account.address]), FEE);
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), 2n * PRICE);
  });

  it("Rejects fake tickets and listings by nonowners", async () => {
    const c = await setup();
    await viem.assertions.revertWith(c.ticket.write.listForResale([999n], { account: c.seller.account }), "Fake ticket");
    await viem.assertions.revertWith(c.ticket.write.listForResale([1n], { account: c.outsider.account }), "Not ticket owner");
  });

  it("Rejects underpayment and inflated resale payments", async () => {
    const c = await setup();
    await c.list();
    for (const value of [PRICE - 1n, PRICE + 1n]) {
      await viem.assertions.revertWith(c.purchase(value), "Incorrect payment");
    }
    assert.equal(await c.ticket.read.ownershipVersion([1n]), 0n);
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), PRICE);
  });

  it("Prevents duplicate listings, self-purchases and repeat sales", async () => {
    const c = await setup();
    await c.list();
    await viem.assertions.revertWith(c.list(), "Already listed");
    await viem.assertions.revertWith(c.ticket.write.buyResale([1n, c.seller.account.address, 1n], { account: c.seller.account, value: PRICE }), "Cannot buy own ticket");
    await c.purchase();
    await viem.assertions.revertWith(c.purchase(), "Not listed");
  });

  it("Prevents buying a second ticket for the same event", async () => {
    const c = await setup();
    await c.ticket.write.buyTicket([1n], { account: c.buyer.account, value: PRICE });
    await c.list();
    await viem.assertions.revertWith(c.purchase(), "Ticket already owned");
  });

  it("Rejects cancelled and stale listing revisions", async () => {
    const c = await setup();
    await c.list();
    await viem.assertions.revertWith(c.ticket.write.cancelResale([1n], { account: c.outsider.account }), "Not ticket owner");
    await c.ticket.write.cancelResale([1n], { account: c.seller.account });
    await viem.assertions.revertWith(c.purchase(), "Not listed");
    await c.list();
    await viem.assertions.revertWith(c.purchase(), "Listing changed");
    await viem.assertions.revertWith(c.ticket.write.buyResale([1n, c.outsider.account.address, 2n], { account: c.buyer.account, value: PRICE }), "Listing changed");
    await c.purchase(PRICE, 2n);
  });

  it("Blocks resale after entry opens or the event is cancelled", async () => {
    const c = await setup();
    await c.list();
    await networkHelpers.time.increaseTo(c.startsAt);
    await viem.assertions.revertWith(c.purchase(), "Resale closed");
    await c.ticket.write.cancelPaidEvent([1n], { account: c.organizer.account });
    await viem.assertions.revertWith(c.purchase(), "Event cancelled");
  });

  it("Rejects resale of free tickets", async () => {
    const c = await setup();
    await c.ticket.write.createEvent(["Free workshop", 5n]);
    await c.ticket.write.reserveTicket([2n], { account: c.seller.account });
    await viem.assertions.revertWith(c.ticket.write.listForResale([2n], { account: c.seller.account }), "Not a paid ticket");
  });

  it("Blocks resale during pause but permits listing cancellation", async () => {
    const c = await setup();
    await c.list();
    await c.ticket.write.emergencyPause();
    await viem.assertions.revertWithCustomError(c.purchase(), c.ticket, "EnforcedPause");
    await c.ticket.write.cancelResale([1n], { account: c.seller.account });
    await viem.assertions.revertWithCustomError(c.list(), c.ticket, "EnforcedPause");
    await c.ticket.write.resumeSystem();
    await c.list();
    await c.purchase(PRICE, 2n);
  });

  it("Gives cancellation refund rights only to the current owner", async () => {
    const c = await setup();
    await c.list();
    await c.purchase();
    await c.ticket.write.cancelPaidEvent([1n], { account: c.organizer.account });
    await viem.assertions.revertWith(c.ticket.write.claimRefund([1n], { account: c.seller.account }), "Not ticket owner");
    await c.ticket.write.claimRefund([1n], { account: c.buyer.account });
    await viem.assertions.revertWith(c.ticket.write.claimRefund([1n], { account: c.buyer.account }), "Already refunded");
    assert.equal(await c.ticket.read.pendingWithdrawals([c.buyer.account.address]), PRICE);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.admin.account.address]), FEE);
    assert.equal((await c.ticket.read.sales([1n]))[4], 0n);
    for (const wallet of [c.seller, c.buyer, c.admin]) await c.ticket.write.withdraw({ account: wallet.account });
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), 0n);
  });

  it("Rejects old owner proofs and admits the new owner", async () => {
    const c = await setup();
    await networkHelpers.time.increaseTo(c.startsAt - 40n);
    const old = await proof(c, c.seller, 0n, "old-owner");
    await c.list();
    await c.purchase();
    await networkHelpers.time.increaseTo(c.startsAt);
    await viem.assertions.revertWith(c.ticket.write.checkIn(old, { account: c.scanner.account }), "Invalid ownership signature");
    const fresh = await proof(c, c.buyer, 1n, "new-owner");
    await c.ticket.write.checkIn(fresh, { account: c.scanner.account });
    assert.equal((await c.ticket.read.tickets([1n]))[2], true);
  });

  it("Invalidates old proofs even if a previous owner buys the ticket back", async () => {
    const c = await setup();
    await networkHelpers.time.increaseTo(c.startsAt - 40n);
    const old = await proof(c, c.seller, 0n, "before-round-trip");
    await c.list();
    await c.purchase();
    await c.ticket.write.listForResale([1n], { account: c.buyer.account });
    await c.ticket.write.buyResale([1n, c.buyer.account.address, 2n], { account: c.seller.account, value: PRICE });
    assert.equal(await c.ticket.read.ownershipVersion([1n]), 2n);
    await networkHelpers.time.increaseTo(c.startsAt);
    await viem.assertions.revertWith(c.ticket.write.checkIn(old, { account: c.scanner.account }), "Invalid ownership signature");
    const fresh = await proof(c, c.seller, 2n, "after-round-trip");
    await c.ticket.write.checkIn(fresh, { account: c.scanner.account });
    assert.equal((await c.ticket.read.tickets([1n]))[2], true);
  });
});
