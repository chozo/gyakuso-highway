# v2 changes (user feedback 2026-12-08)
1. Oncoming cars must actively try to avoid the player's wrong-way car, as much as possible.
   - All types attempt avoidance: they predict the player's lateral position and steer away to the far side / shoulder.
   - Keep type differences only in reaction timing and steering ability: early = reacts far away, steers smoothly; panic = reacts late but DOES try hard (fast, wobbly swerve); truck = tries but steers slowly and is wide, so escape room is limited.
   - Avoidance must NOT be perfect: steering speed / reaction delay are limited, escape can be blocked by neighbouring cars or guardrail, and if the player steers INTO their escape path late, a collision can still happen. The game must still reach 3 hits and game over: re-verify no-input play still eventually collides and ends, and that a player who chases cars can hit them.
   - Add/adjust logic tests: (a) an oncoming car in the player's lane with enough distance and free space moves out of the player's lane before arrival (avoidance succeeds); (b) a late-reaction car with the player moving into its escape path still collides; (c) no-input run still ends by collisions.
   - Visually the avoidance should read on screen: cars visibly change lanes / pull to the shoulder as the player approaches, while flashing headlights.
2. Daytime: the run starts in bright daytime and stays daytime on open highways.
   - Bright blue sky, daylight lighting/shadows, clearly daytime scenery from the title screen through gameplay.
   - Headlight flashing (passing) must remain clearly visible in daylight (strong flash glow).
   - Tunnels (mountain highway) stay dark inside as a contrast, then back to daylight on exit. Remove any dusk/night progression on open roads if present.
   - Screenshot-verify: title and gameplay screenshots are unmistakably daytime, and an oncoming car is seen mid-avoidance (offset from the player's lane, ideally with an early car already moved aside).
Update SPEC.md (v2 section), README.md and BUILD_REPORT.md; bump version label to v2 in the title screen/report. Re-run full logic + screen tests and rebuild index.html. Never put the literal string <a href= inside a JavaScript string.
