// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// @notice SecureTicket X prototype. Local/testnet funds only.
contract SecureTicket is AccessControl, Pausable, EIP712, ReentrancyGuard {
    bytes32 public constant ORGANIZER_ROLE = keccak256("ORGANIZER_ROLE");
    bytes32 public constant SECURITY_ROLE = keccak256("SECURITY_ROLE");
    uint256 public constant MAX_PROOF_LIFETIME = 120;
    uint256 public constant PLATFORM_FEE_BPS = 500;
    uint256 public constant BPS = 10_000;
    uint256 public constant RESALE_FEE_BPS = 300;
    bytes32 public constant RESOLD_CHECKIN_TYPEHASH = keccak256(
        "ResoldCheckIn(uint256 ticketId,address scanner,bytes32 nonce,uint256 issuedAt,uint256 expiresAt,uint256 ownershipVersion)"
    );
    bytes32 public constant CHECKIN_TYPEHASH = keccak256(
        "CheckIn(uint256 ticketId,address scanner,bytes32 nonce,uint256 issuedAt,uint256 expiresAt)"
    );

    address public immutable treasury;
    uint256 public eventCount;
    uint256 public ticketCount;

    // Keep the SmartGate ABI compatible with the original tests.
    struct Event { string name; uint256 capacity; uint256 issued; }
    struct Ticket { uint256 eventId; address owner; bool used; }
    struct Sale {
        address organizer;
        uint256 price;
        uint256 startsAt;
        uint256 endsAt;
        uint256 escrow;
        bool cancelled;
        bool settled;
    }

    struct ResaleListing { address seller; uint256 listingId; }

    mapping(uint256 => ResaleListing) public resaleListings;
    mapping(uint256 => uint256) public ownershipVersion;

    mapping(uint256 => Event) public events;
    mapping(uint256 => Ticket) public tickets;
    mapping(uint256 => mapping(address => bool)) public scanners;
    mapping(uint256 => mapping(address => bool)) public hasTicket;
    mapping(address => mapping(bytes32 => bool)) public usedNonces;
    mapping(uint256 => Sale) public sales;
    mapping(uint256 => bool) public refunded;
    mapping(address => uint256) public pendingWithdrawals;

    event EventCreated(uint256 indexed eventId, string name, uint256 capacity);
    event TicketIssued(uint256 indexed ticketId, uint256 indexed eventId, address indexed owner);
    event ScannerUpdated(uint256 indexed eventId, address indexed scanner, bool authorized);
    event SecureCheckIn(uint256 indexed ticketId, address indexed owner, address indexed scanner, bytes32 nonce, uint256 timestamp);
    event PaidEventCreated(uint256 indexed eventId, address indexed organizer, uint256 price, uint256 startsAt, uint256 endsAt);
    event TicketPurchased(uint256 indexed ticketId, uint256 indexed eventId, address indexed customer, uint256 amount);
    event EventCancelled(uint256 indexed eventId);
    event RefundCredited(uint256 indexed ticketId, address indexed customer, uint256 amount);
    event EventSettled(uint256 indexed eventId, uint256 organizerAmount, uint256 platformFee);
    event Withdrawal(address indexed recipient, uint256 amount);
    event ResaleListed(uint256 indexed ticketId, address indexed seller, uint256 listingId, uint256 price);
    event ResaleCancelled(uint256 indexed ticketId, uint256 listingId);
    event TicketResold(uint256 indexed ticketId, address indexed seller, address indexed buyer,
        uint256 price, uint256 platformFee, uint256 newOwnershipVersion);

    constructor() EIP712("SecureTicketX", "1") {
        treasury = msg.sender;
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ORGANIZER_ROLE, msg.sender);
        _grantRole(SECURITY_ROLE, msg.sender);
    }

    function createEvent(string calldata name, uint256 capacity)
        external onlyRole(ORGANIZER_ROLE) whenNotPaused
    { _createEvent(name, capacity); }

    function _createEvent(string calldata name, uint256 capacity) private returns (uint256 id) {
        require(bytes(name).length > 0, "Invalid name");
        require(capacity > 0, "Invalid capacity");
        id = ++eventCount;
        events[id] = Event(name, capacity, 0);
        emit EventCreated(id, name, capacity);
    }

    function createPaidEvent(string calldata name, uint256 capacity, uint256 price, uint256 startsAt, uint256 endsAt)
        external onlyRole(ORGANIZER_ROLE) whenNotPaused returns (uint256 id)
    {
        require(price > 0, "Invalid price");
        require(startsAt > block.timestamp && endsAt > startsAt, "Invalid schedule");
        id = _createEvent(name, capacity);
        sales[id] = Sale(msg.sender, price, startsAt, endsAt, 0, false, false);
        emit PaidEventCreated(id, msg.sender, price, startsAt, endsAt);
    }

    function authorizeScanner(uint256 eventId, address scanner, bool allowed)
        external onlyRole(SECURITY_ROLE)
    {
        _requireEvent(eventId);
        require(scanner != address(0), "Invalid scanner");
        scanners[eventId][scanner] = allowed;
        emit ScannerUpdated(eventId, scanner, allowed);
    }

    function _requireEvent(uint256 eventId) private view {
        require(eventId > 0 && eventId <= eventCount, "Event not found");
    }

    function reserveTicket(uint256 eventId) external whenNotPaused returns (uint256) {
        _requireEvent(eventId);
        require(sales[eventId].price == 0, "Payment required");
        return _issueTicket(eventId, msg.sender);
    }

    function buyTicket(uint256 eventId) external payable whenNotPaused returns (uint256 id) {
        _requireEvent(eventId);
        Sale storage s = sales[eventId];
        require(s.price != 0, "Not a paid event");
        require(!s.cancelled, "Event cancelled");
        require(block.timestamp < s.startsAt, "Sales closed");
        require(msg.value == s.price, "Incorrect payment");
        id = _issueTicket(eventId, msg.sender);
        s.escrow += msg.value;
        emit TicketPurchased(id, eventId, msg.sender, msg.value);
    }

    function _issueTicket(uint256 eventId, address owner) private returns (uint256 id) {
        Event storage e = events[eventId];
        require(e.issued < e.capacity, "Sold out");
        require(!hasTicket[eventId][owner], "Ticket already owned");
        id = ++ticketCount;
        e.issued++;
        hasTicket[eventId][owner] = true;
        tickets[id] = Ticket(eventId, owner, false);
        emit TicketIssued(id, eventId, owner);
    }

    // Face-value resale only. The original primary payment stays in escrow.
    function _requireResellable(uint256 ticketId) private view {
        require(ticketId > 0 && ticketId <= ticketCount, "Fake ticket");
        Ticket storage t = tickets[ticketId];
        Sale storage s = sales[t.eventId];
        require(!t.used, "Ticket already used");
        require(s.price != 0, "Not a paid ticket");
        require(!s.cancelled, "Event cancelled");
        require(!s.settled && block.timestamp < s.startsAt, "Resale closed");
        require(!refunded[ticketId], "Already refunded");
    }

    function listForResale(uint256 ticketId) external whenNotPaused returns (uint256 listingId) {
        _requireResellable(ticketId);
        require(tickets[ticketId].owner == msg.sender, "Not ticket owner");
        ResaleListing storage listing = resaleListings[ticketId];
        require(listing.seller == address(0), "Already listed");
        listingId = ++listing.listingId;
        listing.seller = msg.sender;
        emit ResaleListed(ticketId, msg.sender, listingId, sales[tickets[ticketId].eventId].price);
    }

    // Listing cancellation is available even during an emergency pause.
    function cancelResale(uint256 ticketId) external {
        ResaleListing storage listing = resaleListings[ticketId];
        require(listing.seller != address(0), "Not listed");
        require(listing.seller == msg.sender && tickets[ticketId].owner == msg.sender, "Not ticket owner");
        listing.seller = address(0);
        emit ResaleCancelled(ticketId, listing.listingId);
    }

    // The buyer binds the purchase to a particular seller and listing revision.
    // No external calls here: seller and platform withdraw credited balances later.
    function buyResale(uint256 ticketId, address expectedSeller, uint256 expectedListingId)
        external payable whenNotPaused
    {
        _requireResellable(ticketId);
        Ticket storage t = tickets[ticketId];
        ResaleListing storage listing = resaleListings[ticketId];
        address seller = listing.seller;
        require(seller != address(0), "Not listed");
        require(seller == expectedSeller && listing.listingId == expectedListingId, "Listing changed");
        require(t.owner == seller, "Listing changed");
        require(msg.sender != seller, "Cannot buy own ticket");
        require(!hasTicket[t.eventId][msg.sender], "Ticket already owned");
        uint256 price = sales[t.eventId].price;
        require(msg.value == price, "Incorrect payment");
        uint256 fee = price * RESALE_FEE_BPS / BPS;

        listing.seller = address(0);
        hasTicket[t.eventId][seller] = false;
        hasTicket[t.eventId][msg.sender] = true;
        t.owner = msg.sender;
        uint256 newVersion = ++ownershipVersion[ticketId];
        pendingWithdrawals[seller] += price - fee;
        pendingWithdrawals[treasury] += fee;
        emit TicketResold(ticketId, seller, msg.sender, price, fee, newVersion);
    }

    function verifyTicket(uint256 ticketId) public view returns (bool) {
        return !paused() && ticketId > 0 && ticketId <= ticketCount
            && !tickets[ticketId].used && !sales[tickets[ticketId].eventId].cancelled;
    }

    function checkIn(uint256 ticketId, bytes32 nonce, uint256 issuedAt, uint256 expiresAt, bytes calldata signature)
        external whenNotPaused
    {
        require(ticketId > 0 && ticketId <= ticketCount, "Fake ticket");
        Ticket storage t = tickets[ticketId];
        require(!t.used, "Ticket already used");
        require(scanners[t.eventId][msg.sender], "Unauthorized scanner");
        Sale storage s = sales[t.eventId];
        if (s.price != 0) {
            require(!s.cancelled, "Event cancelled");
            require(block.timestamp >= s.startsAt && block.timestamp < s.endsAt, "Entry closed");
        }
        require(nonce != bytes32(0), "Invalid nonce");
        require(!usedNonces[msg.sender][nonce], "Replay attack detected");
        require(issuedAt <= block.timestamp, "Proof not yet valid");
        require(expiresAt >= block.timestamp, "Authentication expired");
        require(expiresAt >= issuedAt, "Invalid expiration");
        require(expiresAt - issuedAt <= MAX_PROOF_LIFETIME, "Proof lifetime too long");
        bytes32 structHash = _checkInStructHash(ticketId, nonce, issuedAt, expiresAt);
        require(ECDSA.recover(_hashTypedDataV4(structHash), signature) == t.owner, "Invalid ownership signature");
        usedNonces[msg.sender][nonce] = true;
        t.used = true;
        emit SecureCheckIn(ticketId, t.owner, msg.sender, nonce, block.timestamp);
    }

    // Preserve the original EIP-712 type for tickets never transferred.
    // Every subsequent owner must sign the current ownership version.
    function _checkInStructHash(uint256 ticketId, bytes32 nonce, uint256 issuedAt, uint256 expiresAt)
        private view returns (bytes32)
    {
        uint256 version = ownershipVersion[ticketId];
        if (version == 0) {
            return keccak256(abi.encode(CHECKIN_TYPEHASH, ticketId, msg.sender, nonce, issuedAt, expiresAt));
        }
        return keccak256(abi.encode(RESOLD_CHECKIN_TYPEHASH, ticketId, msg.sender, nonce, issuedAt, expiresAt, version));
    }

    // Cancel before the scheduled end. All paid tickets are refundable,
    // including tickets already used if the event is cancelled during entry.
    function cancelPaidEvent(uint256 eventId) external {
        Sale storage s = sales[eventId];
        require(s.price != 0, "Not a paid event");
        require(msg.sender == s.organizer || hasRole(DEFAULT_ADMIN_ROLE, msg.sender), "Not event manager");
        require(!s.cancelled && !s.settled && block.timestamp < s.endsAt, "Cancellation closed");
        s.cancelled = true;
        emit EventCancelled(eventId);
    }

    function claimRefund(uint256 ticketId) external {
        require(ticketId > 0 && ticketId <= ticketCount, "Fake ticket");
        Ticket storage t = tickets[ticketId];
        Sale storage s = sales[t.eventId];
        require(t.owner == msg.sender, "Not ticket owner");
        require(s.cancelled, "Event not cancelled");
        require(!refunded[ticketId], "Already refunded");
        refunded[ticketId] = true;
        s.escrow -= s.price;
        pendingWithdrawals[msg.sender] += s.price;
        emit RefundCredited(ticketId, msg.sender, s.price);
    }

    // Anyone can finalize a non-cancelled event after its scheduled end.
    // No external transfers occur during settlement or refund crediting.
    function settleEvent(uint256 eventId) external whenNotPaused {
        Sale storage s = sales[eventId];
        require(s.price != 0, "Not a paid event");
        require(!s.cancelled && !s.settled, "Settlement unavailable");
        require(block.timestamp >= s.endsAt, "Event not ended");
        uint256 gross = s.escrow;
        uint256 fee = gross * PLATFORM_FEE_BPS / BPS;
        s.settled = true;
        s.escrow = 0;
        pendingWithdrawals[s.organizer] += gross - fee;
        pendingWithdrawals[treasury] += fee;
        emit EventSettled(eventId, gross - fee, fee);
    }

    // Withdrawals and refunds remain available even during emergency pause.
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Nothing to withdraw");
        pendingWithdrawals[msg.sender] = 0;
        (bool success, ) = payable(msg.sender).call{value: amount}("");
        require(success, "Withdrawal failed");
        emit Withdrawal(msg.sender, amount);
    }

    function emergencyPause() external onlyRole(SECURITY_ROLE) { _pause(); }
    function resumeSystem() external onlyRole(DEFAULT_ADMIN_ROLE) { _unpause(); }
}
