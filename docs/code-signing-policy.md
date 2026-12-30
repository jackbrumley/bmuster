---
layout: default
title: Code signing policy | BMuster
description: How BMuster's Windows programs will be code signed, who approves a release, and what the software sends over the network.
canonical: https://bmuster.com/code-signing-policy
---

# Code signing policy

**The Windows programs are not code signed yet.** Signing is being arranged through [SignPath.io](https://about.signpath.io/) with a certificate from [SignPath Foundation](https://signpath.org/). This page describes how it will work. Until then Windows shows an unknown publisher, and every update is still checked against the project's own release key (below).

## What will be signed

The Windows programs in each [BMuster release](https://github.com/jackbrumley/bmuster/releases): the agent installed on each machine, its tray program, and the Windows server. They are already built from the public source in this repository by GitHub Actions, and only those builds will be submitted for signing. Nothing built on a personal computer will be signed.

No release so far is Authenticode signed.

## Team roles

- Committers and reviewers: [Jack Brumley](https://github.com/jackbrumley)
- Approvers: [Jack Brumley](https://github.com/jackbrumley)

Every signing request will be approved by hand. All accounts with access to the repository and to SignPath use multi-factor authentication.

## Separate update signing

Independently of Windows code signing, every BMuster release manifest is signed with the project's own Ed25519 release key. The key is kept as a GitHub Actions secret, away from every BMuster server, and each release waits for the approver above before it is signed. The server and agents refuse any update that does not carry a valid signature from that key.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

BMuster is self-hosted. An agent connects only to the BMuster server it was enrolled with, which its owner runs. The server checks GitHub for new BMuster releases. Neither sends telemetry, and the project collects no data from anyone's installation.
