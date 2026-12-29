# AUTO digital reception

Choose the **Full** firmware for the DM-32UV and the band of your radio. Select **AUTO** in the VFO or choose **AUTO** as a memory channel's mode in the Web CPS. Tune the control frequency to follow a trunked system. A voice frequency can identify the protocol, but it carries no guarantee that the control channel or the next voice assignment will be advertised there.

| Installed firmware | AUTO reception in the published Full profile |
| --- | --- |
| DM-32UV | DMR conventional and Tier III, P25 conventional and Phase 1 trunk following, NXDN48/96 conventional and Type-C, and the D-STAR, YSF and M17 probes included in that build. The receiver must provide the corresponding input and codec. |

While probing or following a discovered system, the firmware inhibits PTT and subscriber access. An unresolved grant stays on the control frequency. Open **Tools → AUTO system** to view the system or enter a missing receive frequency. Each control frequency can retain up to eight manual channel mappings. A saved AUTO channel reacquires the site when selected. Learned network identity and the complete broadcast plan currently need to be reacquired.

The Full build carries the complete receiver and feature set for the DM-32UV; reduced presets differ in which modes they include.

## Physical acceptance

Record the radio model, board revision, installed image hash, receive frequency, protocol and reference receiver. Use a conducted or shielded setup for checking transmitter output. A software trace alone cannot show whether the PA emitted RF.

| RF stimulus | Evidence to record |
| --- | --- |
| Valid conventional call, wrong sync, corrupted control CRC, then a different valid protocol on the same frequency | Protocol indication, false locks, acquisition delay and time to switch |
| Valid control channel and a clear grant to an unlisted talkgroup | Control and voice frequencies, talkgroup, source, slot, voice audio and return time |
| Unmapped grant, followed by manual mapping and a second grant | Displayed channel number, no retune on the first grant, correct RF on the second, and persistence after restart |
| Interrupted control channel or voice call | End-of-call return, control reacquisition and time until the next followed call |
| PTT, emergency key, beacon interval, registration/affiliation request during AUTO | Independent RF observation and PA key line if accessible, for the entire session including tune transitions |
| Existing analog or manual digital memory, scanning, Digital Monitor and Dual Watch | Entry into AUTO, exit, and restoration of the original receiver configuration |

The published images passed software checks. Per-revision over-the-air acquisition, audio, latency, false locks and RF silence still require measurements.
