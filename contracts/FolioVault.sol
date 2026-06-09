// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IMockRWA {
    function mint(address to, uint256 amount) external;
    function burn(address from, uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}

/// @title FolioVault — AI-managed RWA portfolio vault with an immutable on-chain decision log
/// @notice An autonomous AI agent (the `agent` address) manages the allocation across three
///         Mantle RWA asset classes: tokenized treasuries (USDY), liquid-staked ETH (mETH),
///         and wrapped BTC (FBTC). Every AI decision — target allocation, risk profile,
///         confidence, and a keccak256 hash of the full reasoning report — is executed and
///         recorded permanently on-chain. The contract itself enforces hard safety bounds
///         on the AI: per-rebalance shift limits and risk-profile allocation caps, so even
///         a misbehaving model cannot exceed its mandate.
contract FolioVault {
    // ---------------------------------------------------------------- assets
    IMockRWA public immutable usdy; // tokenized T-bills (stable, yield-bearing)
    IMockRWA public immutable meth; // liquid-staked ETH
    IMockRWA public immutable fbtc; // wrapped BTC

    // ---------------------------------------------------------------- roles
    address public owner;
    address public agent; // the AI agent wallet

    // ---------------------------------------------------------------- risk mandates
    // Risk profiles: 0 = Conservative, 1 = Balanced, 2 = Aggressive.
    // For each profile: minimum USDY weight and maximum volatile (mETH+FBTC) weight, in bps.
    uint16[3] public minStableBps = [6000, 3000, 1000];
    uint16[3] public maxVolatileBps = [4000, 7000, 9000];
    uint16 public constant MAX_SHIFT_BPS = 3000; // max 30-point move per asset per rebalance
    uint16 public constant BPS = 10000;

    uint8 public riskProfile = 1; // set by the user (owner); the AI must obey it

    // ---------------------------------------------------------------- decisions
    struct Decision {
        uint64 timestamp;
        uint16[3] allocationBps; // USDY / mETH / FBTC
        uint8 riskProfile;
        uint16 confidenceBps;
        bytes32 rationaleHash; // keccak256 of the full AI reasoning report
        string reportURI;
    }

    Decision[] private _decisions;

    event AgentSet(address indexed agent);
    event RiskProfileSet(uint8 indexed profile);
    event DecisionExecuted(
        uint256 indexed id,
        uint16[3] allocationBps,
        uint8 riskProfile,
        uint16 confidenceBps,
        bytes32 rationaleHash,
        string reportURI
    );

    // Custom errors (cheaper to deploy than require-strings; the selector names
    // document the failure just as clearly as a revert string).
    error NotOwner();
    error NotAgent();
    error ZeroAgent();
    error BadProfile();
    error AlreadySeeded();
    error BpsNot100();
    error BadConfidence();
    error StableBelowMandate();
    error VolatileAboveMandate();
    error ShiftTooLarge();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    constructor(address _usdy, address _meth, address _fbtc) {
        owner = msg.sender;
        usdy = IMockRWA(_usdy);
        meth = IMockRWA(_meth);
        fbtc = IMockRWA(_fbtc);
    }

    function setAgent(address _agent) external onlyOwner {
        if (_agent == address(0)) revert ZeroAgent();
        agent = _agent;
        emit AgentSet(_agent);
    }

    function setRiskProfile(uint8 profile) external onlyOwner {
        if (profile > 2) revert BadProfile();
        riskProfile = profile;
        emit RiskProfileSet(profile);
    }

    /// @notice Seed the vault with an initial portfolio (USD value units).
    function seed(uint256 totalUnits, uint16[3] calldata allocBps) external onlyOwner {
        if (_decisions.length != 0) revert AlreadySeeded();
        _applyAllocation(totalUnits, allocBps);
        uint16[3] memory alloc = allocBps;
        _decisions.push(
            Decision(uint64(block.timestamp), alloc, riskProfile, BPS, keccak256("genesis"), "genesis")
        );
        emit DecisionExecuted(0, alloc, riskProfile, BPS, keccak256("genesis"), "genesis");
    }

    /// @notice Execute an AI allocation decision. Only callable by the agent, and only
    ///         within the hard risk bounds enforced by this contract.
    function rebalance(
        uint16[3] calldata targetBps,
        uint16 confidenceBps,
        bytes32 rationaleHash,
        string calldata reportURI
    ) external onlyAgent {
        if (targetBps[0] + targetBps[1] + targetBps[2] != BPS) revert BpsNot100();
        if (confidenceBps > BPS) revert BadConfidence();

        // --- hard mandate checks (the contract polices the AI) ---
        if (targetBps[0] < minStableBps[riskProfile]) revert StableBelowMandate();
        if (targetBps[1] + targetBps[2] > maxVolatileBps[riskProfile]) revert VolatileAboveMandate();

        uint16[3] memory current = currentAllocationBps();
        for (uint256 i = 0; i < 3; i++) {
            uint16 shift = targetBps[i] > current[i] ? targetBps[i] - current[i] : current[i] - targetBps[i];
            if (shift > MAX_SHIFT_BPS) revert ShiftTooLarge();
        }

        _applyAllocation(totalUnits_(), targetBps);

        uint16[3] memory alloc = targetBps;
        uint256 id = _decisions.length;
        _decisions.push(
            Decision(uint64(block.timestamp), alloc, riskProfile, confidenceBps, rationaleHash, reportURI)
        );
        emit DecisionExecuted(id, alloc, riskProfile, confidenceBps, rationaleHash, reportURI);
    }

    // ---------------------------------------------------------------- views
    function totalUnits_() public view returns (uint256) {
        return usdy.balanceOf(address(this)) + meth.balanceOf(address(this)) + fbtc.balanceOf(address(this));
    }

    function currentAllocationBps() public view returns (uint16[3] memory alloc) {
        uint256 total = totalUnits_();
        if (total == 0) return alloc;
        alloc[0] = uint16((usdy.balanceOf(address(this)) * BPS) / total);
        alloc[1] = uint16((meth.balanceOf(address(this)) * BPS) / total);
        alloc[2] = uint16(BPS - alloc[0] - alloc[1]);
    }

    function decisionCount() external view returns (uint256) {
        return _decisions.length;
    }

    function getDecision(uint256 id)
        external
        view
        returns (
            uint64 timestamp,
            uint16[3] memory allocationBps,
            uint8 profile,
            uint16 confidenceBps,
            bytes32 rationaleHash,
            string memory reportURI
        )
    {
        Decision storage d = _decisions[id];
        return (d.timestamp, d.allocationBps, d.riskProfile, d.confidenceBps, d.rationaleHash, d.reportURI);
    }

    // ---------------------------------------------------------------- internal
    /// @dev Adjust mock token balances so the vault's holdings match the target allocation.
    ///      On mainnet this would be a DEX route (Merchant Moe / Agni); on testnet we
    ///      mint/burn USD value units to make the on-chain state verifiable.
    function _applyAllocation(uint256 totalUnits, uint16[3] memory allocBps) internal {
        IMockRWA[3] memory assets = [usdy, meth, fbtc];
        for (uint256 i = 0; i < 3; i++) {
            uint256 target = (totalUnits * allocBps[i]) / BPS;
            uint256 bal = assets[i].balanceOf(address(this));
            if (target > bal) {
                assets[i].mint(address(this), target - bal);
            } else if (bal > target) {
                assets[i].burn(address(this), bal - target);
            }
        }
    }
}
