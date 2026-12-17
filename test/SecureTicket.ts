
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { keccak256, toHex } from "viem";

const { viem, networkHelpers } = await network.create();

describe("SecureTicket X - Security Tests", () => {

  // Deploy a fresh contract for testing
  async function setup() {
    const [admin, customer, scanner, attacker] =
      await viem.getWalletClients();

    const publicClient = await viem.getPublicClient();

    const ticket = await viem.deployContract(
      "SecureTicket"
    );

    await ticket.write.createEvent([
      "Casablanca Live",
      100n
    ]);

    await ticket.write.authorizeScanner([
      1n,
      scanner.account.address,
      true
    ]);

    await ticket.write.reserveTicket([1n], {
      account: customer.account
    });

    return {
      ticket,
      admin,
      customer,
      scanner,
      attacker,
      publicClient
    };
  }

  // Generate an EIP-712 authentication proof
  async function generateProof(
    ctx: Awaited<ReturnType<typeof setup>>,
    fakeOwner = false,
    ticketId = 1n
  ) {
    const block = await ctx.publicClient.getBlock();

    const issuedAt = block.timestamp;
    const expiresAt = issuedAt + 120n;

    const nonce = keccak256(
      toHex("smartgate-test-challenge")
    );

    const signer = fakeOwner
      ? ctx.attacker
      : ctx.customer;

    const signature = await signer.signTypedData({
      account: signer.account,

      domain: {
        name: "SecureTicketX",
        version: "1",
        chainId: await ctx.publicClient.getChainId(),
        verifyingContract: ctx.ticket.address
      },

      types: {
        CheckIn: [
          { name: "ticketId", type: "uint256" },
          { name: "scanner", type: "address" },
          { name: "nonce", type: "bytes32" },
          { name: "issuedAt", type: "uint256" },
          { name: "expiresAt", type: "uint256" }
        ]
      },

      primaryType: "CheckIn",

      message: {
        ticketId,
        scanner: ctx.scanner.account.address,
        nonce,
        issuedAt,
        expiresAt
      }
    });

    return [
      ticketId,
      nonce,
      issuedAt,
      expiresAt,
      signature
    ] as const;
  }

  // TEST 1: Legitimate customer
  it("Allows a valid ticket owner to enter", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx);

    await ctx.ticket.write.checkIn(proof, {
      account: ctx.scanner.account
    });

    const data = await ctx.ticket.read.tickets([1n]);

    assert.equal(data[2], true);
    assert.equal(
      await ctx.ticket.read.verifyTicket([1n]),
      false
    );
  });

  // TEST 2: Fake ticket
  it("Rejects a fake ticket", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx, false, 999n);

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.scanner.account
      }),
      "Fake ticket"
    );
  });

  // TEST 3: Duplicate ticket
  it("Rejects a second check-in", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx);

    await ctx.ticket.write.checkIn(proof, {
      account: ctx.scanner.account
    });

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.scanner.account
      }),
      "Ticket already used"
    );
  });

  // TEST 4: Identity spoofing
  it("Rejects a signature from a fake owner", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx, true);

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.scanner.account
      }),
      "Invalid ownership signature"
    );
  });

  // TEST 5: Unauthorized scanner
  it("Rejects an unauthorized scanner", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx);

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.attacker.account
      }),
      "Unauthorized scanner"
    );
  });

  // TEST 6: Expired authentication
  it("Rejects an expired authentication proof", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx);

    await networkHelpers.time.increase(121);

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.scanner.account
      }),
      "Authentication expired"
    );
  });

  // TEST 7: Duplicate reservation
  it("Prevents duplicate ticket reservations", async () => {
    const ctx = await setup();

    await viem.assertions.revertWith(
      ctx.ticket.write.reserveTicket([1n], {
        account: ctx.customer.account
      }),
      "Ticket already owned"
    );
  });

  // TEST 8: Emergency lockdown
  it("Blocks check-ins during emergency lockdown", async () => {
    const ctx = await setup();
    const proof = await generateProof(ctx);

    await ctx.ticket.write.emergencyPause();

    assert.equal(
      await ctx.ticket.read.paused(),
      true
    );

    await viem.assertions.revertWithCustomError(
      ctx.ticket.write.checkIn(proof, {
        account: ctx.scanner.account
      }),
      ctx.ticket,
      "EnforcedPause"
    );
  });

  // TEST 9: Nonce replay protection
  it("Rejects a consumed nonce for another ticket", async () => {
    const ctx = await setup();

    await ctx.ticket.write.reserveTicket([1n], {
      account: ctx.attacker.account
    });

    const firstProof = await generateProof(ctx);

    await ctx.ticket.write.checkIn(firstProof, {
      account: ctx.scanner.account
    });

    const secondProof = await generateProof(
      ctx, true, 2n
    );

    await viem.assertions.revertWith(
      ctx.ticket.write.checkIn(secondProof, {
        account: ctx.scanner.account
      }),
      "Replay attack detected"
    );
  });

});
