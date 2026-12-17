
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

contract SecureTicket is AccessControl, Pausable, EIP712 {

    bytes32 public constant ORGANIZER_ROLE =
        keccak256("ORGANIZER_ROLE");

    bytes32 public constant SECURITY_ROLE =
        keccak256("SECURITY_ROLE");

    uint256 public constant MAX_PROOF_LIFETIME = 120;

    bytes32 public constant CHECKIN_TYPEHASH =
        keccak256(
            "CheckIn(uint256 ticketId,address scanner,bytes32 nonce,uint256 issuedAt,uint256 expiresAt)"
        );

    uint256 public eventCount;
    uint256 public ticketCount;

    struct Event {
        string name;
        uint256 capacity;
        uint256 issued;
    }

    struct Ticket {
        uint256 eventId;
        address owner;
        bool used;
    }

    mapping(uint256 => Event) public events;
    mapping(uint256 => Ticket) public tickets;

    mapping(uint256 => mapping(address => bool))
        public scanners;

    mapping(uint256 => mapping(address => bool))
        public hasTicket;

    mapping(address => mapping(bytes32 => bool))
        public usedNonces;

    event EventCreated(
        uint256 indexed eventId,
        string name,
        uint256 capacity
    );

    event TicketIssued(
        uint256 indexed ticketId,
        uint256 indexed eventId,
        address indexed owner
    );

    event ScannerUpdated(
        uint256 indexed eventId,
        address indexed scanner,
        bool authorized
    );

    event SecureCheckIn(
        uint256 indexed ticketId,
        address indexed owner,
        address indexed scanner,
        bytes32 nonce,
        uint256 timestamp
    );

    constructor() EIP712("SecureTicketX", "1") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ORGANIZER_ROLE, msg.sender);
        _grantRole(SECURITY_ROLE, msg.sender);
    }

    function createEvent(
        string calldata name,
        uint256 capacity
    )
        external
        onlyRole(ORGANIZER_ROLE)
        whenNotPaused
    {
        require(bytes(name).length > 0, "Invalid name");
        require(capacity > 0, "Invalid capacity");

        eventCount++;
        events[eventCount] = Event(name, capacity, 0);

        emit EventCreated(eventCount, name, capacity);
    }

    function authorizeScanner(
        uint256 eventId,
        address scanner,
        bool allowed
    )
        external
        onlyRole(SECURITY_ROLE)
    {
        require(
            eventId > 0 && eventId <= eventCount,
            "Event not found"
        );

        require(scanner != address(0), "Invalid scanner");

        scanners[eventId][scanner] = allowed;

        emit ScannerUpdated(eventId, scanner, allowed);
    }

    function reserveTicket(
        uint256 eventId
    )
        external
        whenNotPaused
        returns (uint256)
    {
        require(
            eventId > 0 && eventId <= eventCount,
            "Event not found"
        );

        Event storage e = events[eventId];

        require(e.issued < e.capacity, "Sold out");

        require(
            !hasTicket[eventId][msg.sender],
            "Ticket already owned"
        );

        ticketCount++;
        e.issued++;

        hasTicket[eventId][msg.sender] = true;

        tickets[ticketCount] = Ticket(
            eventId,
            msg.sender,
            false
        );

        emit TicketIssued(ticketCount, eventId, msg.sender);

        return ticketCount;
    }

    function verifyTicket(
        uint256 ticketId
    ) public view returns (bool) {
        return !paused()
            && ticketId > 0
            && ticketId <= ticketCount
            && !tickets[ticketId].used;
    }

    function checkIn(
        uint256 ticketId,
        bytes32 nonce,
        uint256 issuedAt,
        uint256 expiresAt,
        bytes calldata signature
    )
        external
        whenNotPaused
    {
        require(
            ticketId > 0 && ticketId <= ticketCount,
            "Fake ticket"
        );

        Ticket storage t = tickets[ticketId];

        require(!t.used, "Ticket already used");

        require(
            scanners[t.eventId][msg.sender],
            "Unauthorized scanner"
        );

        require(nonce != bytes32(0), "Invalid nonce");

        require(
            !usedNonces[msg.sender][nonce],
            "Replay attack detected"
        );

        require(
            issuedAt <= block.timestamp,
            "Proof not yet valid"
        );

        require(
            expiresAt >= block.timestamp,
            "Authentication expired"
        );

        require(
            expiresAt >= issuedAt,
            "Invalid expiration"
        );

        require(
            expiresAt - issuedAt <= MAX_PROOF_LIFETIME,
            "Proof lifetime too long"
        );

        bytes32 structHash = keccak256(
            abi.encode(
                CHECKIN_TYPEHASH,
                ticketId,
                msg.sender,
                nonce,
                issuedAt,
                expiresAt
            )
        );

        bytes32 digest = _hashTypedDataV4(structHash);

        address recoveredSigner = ECDSA.recover(
            digest,
            signature
        );

        require(
            recoveredSigner == t.owner,
            "Invalid ownership signature"
        );

        usedNonces[msg.sender][nonce] = true;
        t.used = true;

        emit SecureCheckIn(
            ticketId,
            t.owner,
            msg.sender,
            nonce,
            block.timestamp
        );
    }

    function emergencyPause()
        external
        onlyRole(SECURITY_ROLE)
    {
        _pause();
    }

    function resumeSystem()
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        _unpause();
    }
}
