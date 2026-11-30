# Prompt Specification — v1.0.0

**Version:** `v1.0.0`  
**Title:** Geometric Explanation of the Harmonic Mean  
**Status:** Active Default Baseline

## Canonical Prompt Text

> Create a deterministic 15-second (12–18s acceptable) 1920x1080 @ 30fps silent HyperFrames animation explaining the geometric meaning of the harmonic mean H(a, b) = 2ab / (a + b) for two positive real numbers a > 0 and b > 0.
>
> Requirements:
>
> 1. Introduce two distinct positive quantities a and b visually (for example: trapezoid parallel sides / crossed ladders / semicircle diameters / dual-rate round trip).
> 2. Show step-by-step geometric construction and labeling leading to the segment or rate equal to H(a, b) = 2ab / (a + b).
> 3. Keep mathematical notation accurate, variables unambiguously defined, and graphic proportions faithful to the labeled lengths.
> 4. Use clean dark-ground geometry typography, smooth seekable GSAP or requestAnimationFrame-compatible timeline keyframes, and zero audio.
> 5. Output a self-contained HyperFrames HTML/CSS/JS project.

## Uniform Output Specification

| Parameter         | Requirement                                                                  |
| ----------------- | ---------------------------------------------------------------------------- |
| Resolution        | `1920 × 1080` (16:9)                                                         |
| Frame Rate        | `30 fps`                                                                     |
| Target Duration   | `15.0s` (accepted window: `12.0s – 18.0s` / `12000 – 18000 ms`)              |
| Container & Codec | `MP4` (`H.264`, `yuv420p`, `+faststart`)                                     |
| Audio Policy      | Silent (no audio stream)                                                     |
| Max File Size     | `50 MB`                                                                      |
| Approved Font Set | `Inter`, `IBM Plex Sans`, `IBM Plex Mono`, `JetBrains Mono`, `STIX Two Text` |

## Mathematical Reference & Correctness Checklist

For two positive numbers $a > 0$ and $b > 0$, the harmonic mean is:

$$H(a, b) = \frac{2ab}{a + b} = \frac{2}{\frac{1}{a} + \frac{1}{b}}$$

Valid geometric constructions include:

1. **Trapezoid Diagonal Chord**: A trapezoid with parallel vertical bases of lengths $a$ and $b$. The horizontal chord passing through the intersection of its two diagonals has length $H(a, b) = \frac{2ab}{a+b}$.
2. **Crossed Ladders**: Two segments reaching heights $a$ and $b$ on opposite walls cross at height $h = \frac{ab}{a+b} = \frac{1}{2} H(a,b)$.
3. **Semicircle Construction**: On a diameter $a + b$, the radius is $A = \frac{a+b}{2}$, the altitude at the split point is $G = \sqrt{ab}$, and the projection onto the radius gives $H = \frac{G^2}{A} = \frac{2ab}{a+b}$.

Review checklist:

- Explicit domain $a > 0, b > 0$
- Formula stated accurately as $H(a,b) = \frac{2ab}{a+b}$
- Proportions in drawn figures remain consistent with algebraic labels
- Step-by-step causal linkage from geometry to algebra (not static slides alone)

## Versioning Policy

Never overwrite an existing `prompt_version` in place. Any edit to the prompt wording or render specification must be registered under a new semantic prompt version (e.g., `v1.1.0`) so rankings across incompatible tasks are never conflated.
