# Methodology & Disclosures

## 1. Benchmark Purpose

Harmonic Mean Arena measures human preferences over animated mathematical explanations produced by different language models using **HyperFrames** under identical prompts and output specifications.

## 2. Blind A/B Protocol

- **Single-Blind Presentation:** Visitors see two side-by-side 16:9 videos labeled **Model A** and **Model B**. Video URLs use opaque ULID identifiers (`<videoId>.mp4`), and `/api/v1/battles/next` strips model names, provider IDs, and source filenames.
- **Randomized Placement:** For every battle served, side A and side B order is chosen via an unbiased `50/50` coin flip (`crypto.randomInt(0, 2)`).
- **Same Prompt & Cross-Model Enforcement:** Both database triggers (`trg_battles_validate_pair`) and service logic guarantee that two paired videos belong to the same `prompt_id`, belong to different `model_id`s, and never mix official (`is_demo = 0`) and demo (`is_demo = 1`) assets.
- **Exposure Balancing:** The battle sampler prefers models with fewer scored matches and avoids repeating pairs already seen by the same voter token when unseen pairs remain.
- **Single-Blind Disclosure:** Because project maintainers generate, render, and import videos offline, maintainers know which assets came from which model; therefore, this is a single-blind evaluation rather than strict double-blind.

## 3. Voting Outcomes & Elo Rating System

Visitors may cast one of four formal votes or skip:

| Choice     | Meaning                                      | Elo Score $(S_A, S_B)$ | Elo Updated?                   |
| ---------- | -------------------------------------------- | ---------------------- | ------------------------------ |
| `A_WIN`    | Animation A is better                        | $(1, 0)$               | Yes                            |
| `B_WIN`    | Animation B is better                        | $(0, 1)$               | Yes                            |
| `TIE`      | Both animations are comparably good          | $(0.5, 0.5)$           | Yes                            |
| `BOTH_BAD` | Neither animation meets acceptable standards | N/A                    | **No** (tracked independently) |
| `SKIP`     | Matchup skipped                              | N/A                    | **No**                         |

Configuration defaults:

- Initial rating: $R_0 = 1000$
- Update sensitivity: $K = 32$

Expected score and updates:

$$E_A = \frac{1}{1 + 10^{(R_B - R_A)/400}}, \qquad R'_A = R_A + K(S_A - E_A)$$

### Metric Definitions

- **Win Rate:** $\frac{\text{wins}}{\text{wins} + \text{losses}}$ (ties and `BOTH_BAD` excluded from denominator).
- **Score Rate:** $\frac{\text{wins} + 0.5 \cdot \text{ties}}{\text{wins} + \text{losses} + \text{ties}}$ (`BOTH_BAD` excluded from denominator).

### Sample-Size Uncertainty

Models with fewer than `10` scored matches are explicitly flagged **Insufficient data**. Small-sample Elo ratings exhibit high variance and must not be interpreted as objective proof of general mathematical or coding capability. Once larger vote counts accumulate, Bradley–Terry modeling and bootstrap confidence intervals can be evaluated offline over the exported vote logs.

## 4. Anonymous Voter Tokens & Privacy

- No account registration is required.
- The browser creates a random anonymous token stored in `localStorage` (`hma_anonymous_voter_token_v1`).
- The API hashes this token using HMAC-SHA256 with a server-side secret salt (`VOTER_HASH_SALT`) before saving to SQLite.
- This mechanism limits casual repeat voting on the same battle (`votes.battle_id UNIQUE`) and avoids showing identical pairs back-to-back, but **is not strong sybil protection** (clearing browser storage or switching devices issues a new token).
- Public CSV and JSON exports omit `voter_token_hash`, `idempotency_key`, IP addresses, and server filesystem paths.

## 5. Independence & Third-Party Attribution

- Harmonic Mean Arena is an independent open-source project inspired by Code2Video Arena and Chatbot Arena workflows. It has **no official affiliation** with Kaggle, HeyGen, or any language model provider.
- Video compositions are rendered via **HyperFrames** (`https://github.com/heygen-com/hyperframes`), licensed under the **Apache License 2.0**. See [NOTICE](../NOTICE).
