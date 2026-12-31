# Third party

No code was copied from other people's projects. Two ideas were taken from Hermes Agent
(https://github.com/NousResearch/hermes-agent, MIT License, Copyright (c) 2025 Nous Research):

- resting a spent account until its reset, with growing waits when none is named (`agent/fallback_cooldown.py`)
- a background review that proposes memories and skills (`agent/background_review.py`)

The reset-time parsing, the `claude` command flags and the memory rules are adapted from the owner's own Lee
(an earlier project of the same owner).
