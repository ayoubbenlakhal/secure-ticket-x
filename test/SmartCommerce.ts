import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseEther, keccak256, toHex } from "viem";

const { viem, networkHelpers } = await network.create();
const PRICE = parseEther("0.01");

async function setup(capacity = 2n) {
  const [admin, organizer, customer, scanner, attacker] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const ticket = await viem.deployContract("SecureTicket");
  await ticket.write.grantRole([await ticket.read.ORGANIZER_ROLE(), organizer.account.address]);
  const now = (await publicClient.getBlock()).timestamp;
  const startsAt = now + 600n;
  const endsAt = now + 1200n;
  await ticket.write.createPaidEvent(["Casablanca Live", capacity, PRICE, startsAt, endsAt], { account: organizer.account });
  await ticket.write.authorizeScanner([1n, scanner.account.address, true]);
  const buy = () => ticket.write.buyTicket([1n], { account: customer.account, value: PRICE });
  return { admin, organizer, customer, scanner, attacker, publicClient, ticket, buy, startsAt, endsAt };
}

describe("SmartCommerce - Payment protection", () => {
  it("Issues a ticket and holds payment in escrow", async () => {
    const c = await setup();
    await c.buy();
    assert.equal((await c.ticket.read.tickets([1n]))[1].toLowerCase(), c.customer.account.address.toLowerCase());
    assert.equal((await c.ticket.read.sales([1n]))[4], PRICE);
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), PRICE);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.organizer.account.address]), 0n);
  });

  it("Rejects underpayment and overpayment", async () => {
    const c = await setup();
    for (const value of [PRICE - 1n, PRICE + 1n]) {
      await viem.assertions.revertWith(c.ticket.write.buyTicket([1n], { account: c.customer.account, value }), "Incorrect payment");
    }
    assert.equal(await c.ticket.read.ticketCount(), 0n);
  });

  it("Rejects free reservation of a paid ticket", async () => {
    const c = await setup();
    await viem.assertions.revertWith(c.ticket.write.reserveTicket([1n], { account: c.customer.account }), "Payment required");
  });

  it("Prevents overselling and duplicate purchases", async () => {
    const c = await setup();
    await c.buy();
    await viem.assertions.revertWith(c.buy(), "Ticket already owned");
    await c.ticket.write.buyTicket([1n], { account: c.attacker.account, value: PRICE });
    await viem.assertions.revertWith(c.ticket.write.buyTicket([1n], { account: c.scanner.account, value: PRICE }), "Sold out");
    assert.equal((await c.ticket.read.sales([1n]))[4], PRICE * 2n);
  });

  it("Rejects early settlement and unauthorized withdrawals", async () => {
    const c = await setup();
    await c.buy();
    await viem.assertions.revertWith(c.ticket.write.settleEvent([1n]), "Event not ended");
    await viem.assertions.revertWith(c.ticket.write.withdraw({ account: c.organizer.account }), "Nothing to withdraw");
  });

  it("Splits revenue 95/5 after the event and allows withdrawals only once", async () => {
    const c = await setup();
    await c.buy();
    await networkHelpers.time.increaseTo(c.endsAt);
    await c.ticket.write.settleEvent([1n]);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.organizer.account.address]), PRICE * 95n / 100n);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.admin.account.address]), PRICE * 5n / 100n);
    await viem.assertions.revertWith(c.ticket.write.settleEvent([1n]), "Settlement unavailable");
    await c.ticket.write.withdraw({ account: c.organizer.account });
    await c.ticket.write.withdraw({ account: c.admin.account });
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), 0n);
    await viem.assertions.revertWith(c.ticket.write.withdraw({ account: c.organizer.account }), "Nothing to withdraw");
  });

  it("Rejects unauthorized cancellation and refunds by nonowners", async () => {
    const c = await setup();
    await c.buy();
    await viem.assertions.revertWith(c.ticket.write.cancelPaidEvent([1n], { account: c.attacker.account }), "Not event manager");
    await c.ticket.write.cancelPaidEvent([1n], { account: c.organizer.account });
    await viem.assertions.revertWith(c.ticket.write.claimRefund([1n], { account: c.attacker.account }), "Not ticket owner");
  });

  it("Credits a full refund once and blocks cancelled event settlement", async () => {
    const c = await setup();
    await c.buy();
    await c.ticket.write.cancelPaidEvent([1n], { account: c.organizer.account });
    assert.equal(await c.ticket.read.verifyTicket([1n]), false);
    await viem.assertions.revertWith(c.ticket.write.buyTicket([1n], { account: c.attacker.account, value: PRICE }), "Event cancelled");
    await c.ticket.write.emergencyPause();
    await c.ticket.write.claimRefund([1n], { account: c.customer.account });
    assert.equal(await c.ticket.read.pendingWithdrawals([c.customer.account.address]), PRICE);
    await viem.assertions.revertWith(c.ticket.write.claimRefund([1n], { account: c.customer.account }), "Already refunded");
    await c.ticket.write.withdraw({ account: c.customer.account });
    assert.equal(await c.publicClient.getBalance({ address: c.ticket.address }), 0n);
    assert.equal(await c.ticket.read.pendingWithdrawals([c.admin.account.address]), 0n);
    await c.ticket.write.resumeSystem();
    await networkHelpers.time.increaseTo(c.endsAt);
    await viem.assertions.revertWith(c.ticket.write.settleEvent([1n]), "Settlement unavailable");
  });

  it("Closes ticket sales at the scheduled start", async () => {
    const c = await setup();
    await networkHelpers.time.increaseTo(c.startsAt);
    await viem.assertions.revertWith(c.buy(), "Sales closed");
  });

  it("Restricts paid check-in to the scheduled entry window", async () => {
    const c = await setup();
    await c.buy();
    const proof = async () => {
      const issuedAt = (await c.publicClient.getBlock()).timestamp;
      const expiresAt = issuedAt + 120n;
      const nonce = keccak256(toHex("paid-event-test"));
      const signature = await c.customer.signTypedData({
        account: c.customer.account,
        domain: { name: "SecureTicketX", version: "1", chainId: await c.publicClient.getChainId(), verifyingContract: c.ticket.address },
        types: { CheckIn: [
          { name: "ticketId", type: "uint256" }, { name: "scanner", type: "address" },
          { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint256" }, { name: "expiresAt", type: "uint256" }
        ] },
        primaryType: "CheckIn",
        message: { ticketId: 1n, scanner: c.scanner.account.address, nonce, issuedAt, expiresAt }
      });
      return [1n, nonce, issuedAt, expiresAt, signature] as const;
    };
    await viem.assertions.revertWith(c.ticket.write.checkIn(await proof(), { account: c.scanner.account }), "Entry closed");
    await networkHelpers.time.increaseTo(c.startsAt);
    await c.ticket.write.checkIn(await proof(), { account: c.scanner.account });
    assert.equal((await c.ticket.read.tickets([1n]))[2], true);
  });
});
