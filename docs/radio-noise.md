# Using radio static for dice rolls

In the VTT profile, TSim can use live radio static as an extra source of
randomness (entropy). The radio supplies a signal, not a die result. TSim
extracts low-order bits from audio samples and can mix that input with
the operating system's random bytes for a verifiable roll.

## Connect a receiver

1. Tune a radio between stations until you hear steady hiss instead of
   speech or music. Some receivers mute empty channels. If yours does,
   check for a squelch or mute setting.
2. Connect the receiver's line output to **Line In** on the computer
   running TSim, not the player's browser computer. A USB audio interface
   with a line input also works. Check that the operating system's input
   meter responds when you change the signal.
3. Sign in at the server administrator address (not as a game GM),
   open **Lobby > Entropy**, select that input and
   click **Start**. Check **VOL** for signal level and **NOISE** for the
   noise estimate. Avoid silence or a level pinned at maximum. Use **Stop**
   before changing inputs.

The example configuration has audio capture off at startup. The default
device (`audioEntropy.deviceId: -1`) may be a microphone. Select the
radio input explicitly and check it again after changing sound hardware.

## Choose what happens if the radio stops

Open **Entropy Admin > Policy**. For rolls with proofs, check **Enabled**,
review **Min sources** and **Min external**, then click **Save Policy**.
The example configuration starts with verification disabled. The radio is
part of the server's contribution, not a second computer.

For a **server-only test**, set **Min sources** to **1** and **Min
external** to **0**. This tests the radio without independent participants.
To require another computer, pair an agent and set those values to **2**
and **1** respectively, with degraded fallbacks disabled.

Under **TSim Default Source Fallback**, choose a primary source mode:

| Mode | Server contribution |
| --- | --- |
| Crypto + TSim audio preferred | Mix in eligible audio when available. Otherwise use operating system randomness. |
| Crypto only | Do not mix server audio into the verifiable contribution. |
| TSim audio required | Reject an unavailable audio contribution unless the degraded fallback is allowed. |

**TSim audio fallback** sets the minimum acceptable quality. Progressive
accepts even weak audio. A paused input or insufficient buffered data
can still prevent audio from being used. Click **Save TSim Default Source**.

To require a proof and server audio, enable **Required** in the policy,
select **TSim audio required** and clear **Allow TSim primary / crypto-only
degraded fallback**. Save both sections. Test before play: a missing
signal or too few participating sources can now prevent rolls.

## Check one roll

1. Make a test roll. Open **Entropy Admin > Proofs** and select that roll.
2. Inspect the server's **Seed tier** in the full proof. A value such as
   `server-audio-good` indicates that server audio contributed.
   `crypto-only` means it did not, even if the lobby meter is moving.
3. Select **Verify again** to check the recorded contributions. Under
   **Advanced proof data**, use **Download JSON** to keep the receipt.
   What you can see depends on the roll's visibility and your role.

For a comparison, use the preferred mode, stop capture in the lobby and
make another roll with the same external sources. Check the new proof
for `crypto-only`, then restart capture. The proof records how TSim
used the input. It cannot identify the connected receiver or certify
that the signal was unpredictable.

## Add independent computers

The preview includes [agent source and build instructions](../packages/entropy-agent/README.md),
not a prebuilt agent ZIP. The installer buttons require a separately
prepared package on the server. Pair an entropy agent on another
computer to contribute separately. Each participating agent signs a
commitment before revealing its contribution. **Min external** counts
external sources, and the agent audio quality setting applies to those
agents, not to the server's radio. Check the proof for the sources that
actually participated and any degraded result.
