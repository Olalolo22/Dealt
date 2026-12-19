use anchor_lang::prelude::*;

#[error_code]
pub enum DealtError {
    #[msg("Round duration must be between 30 and 180 seconds")]
    InvalidDuration,
    #[msg("A table seats between 2 and 6 players")]
    InvalidMaxPlayers,
    #[msg("Unsupported price feed")]
    UnsupportedPriceFeed,
    #[msg("Room is not open for joining")]
    RoomNotInLobby,
    #[msg("Hands have not been requested for this room")]
    RoomNotDealing,
    #[msg("Hands have not been dealt yet")]
    RoomNotDealt,
    #[msg("Round is not live")]
    RoomNotLive,
    #[msg("Room has not finished or been aborted yet")]
    RoomNotFinished,
    #[msg("Room is full")]
    RoomFull,
    #[msg("A table needs at least two players to start")]
    NotEnoughPlayers,
    #[msg("Player already joined this room")]
    AlreadyJoined,
    #[msg("Signer is not this seat's wallet or session key")]
    UnauthorizedSigner,
    #[msg("Player seat not found in room")]
    PlayerNotFound,
    #[msg("Card slot must be 0-4, or 255 to fold to flat")]
    InvalidCardSlot,
    #[msg("That card has already been played")]
    CardAlreadyPlayed,
    #[msg("Already flat: nothing to fold")]
    AlreadyFlat,
    #[msg("Round timer has already expired")]
    RoundExpired,
    #[msg("Round timer has not ended yet")]
    RoundStillActive,
    #[msg("Invalid oracle account owner or layout")]
    InvalidOracleAccount,
    #[msg("Oracle price feed does not match room configuration")]
    OracleFeedMismatch,
    #[msg("Oracle price is non-positive or stale")]
    StaleOrInvalidPrice,
    #[msg("Payout or refund for this seat has already been claimed")]
    AlreadyClaimed,
    #[msg("Recipient account does not match seat wallet")]
    WinnerMismatch,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Room cannot be cancelled once other players have joined")]
    CannotCancelWithOthers,
    #[msg("Invalid arena account data")]
    InvalidArenaAccount,
    #[msg("Session key cannot be default or collide with an existing wallet or session key")]
    SessionKeyCollision,
    #[msg("Stale room timeout has not elapsed yet")]
    StaleTimeoutNotReached,
    #[msg("Seat is not eligible for payout in this round")]
    SeatNotWinner,
    #[msg("Hand account does not match this room and seat")]
    InvalidHandAccount,
    #[msg("Every seat's hand account (and its permission) must be passed, in seat order")]
    MissingHandAccounts,
    #[msg("Permission account does not match the hand")]
    InvalidPermissionAccount,
}
