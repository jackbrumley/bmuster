# SPEC-DESKTOP-VIEWPORT: Display picker, laptop zoom and sharper zoomed views

**Status:** IMPLEMENTED (v0.5.5). "Sharper zoomed views", V4, V6 and the crop parts of V5 were replaced in v0.7.0 by [SPEC-SHARP-PICTURE](SPEC-SHARP-PICTURE.md).

## Problem

On a laptop, a large remote desktop can be hard to read. The display picker stays open under the floating toolbar, and its pill-shaped background pinches in around rows of wrapped buttons. The desktop has touchscreen pinch and edge panning, while laptop trackpad zoom gestures currently take the wheel-input path.

In Fit, the agent scales the entire selected picture to fit the viewer's dimensions and pixel ratio before encoding JPEG tiles. The browser enlarges those same tiles when zooming. For example, fitting a 3840 × 2160 display into a 1280 × 720 viewport at device pixel ratio 1 discards two thirds of the samples in each direction. Zooming to 3× can show the middle 1280 × 720 source pixels at their original size if the agent sends them directly. The existing Picture → Scale → 100% setting already sends a full-resolution picture for comparison, with the bandwidth and decoding cost of encoding a larger area when it changes.

## Toolbar and zoom

1. Add a **Displays** button to the shared session tools when multiple displays are available. It opens the shared picker with the current display marked and All screens where supported. Start closed. Close after selection, on Escape or when the viewer dismisses it. Return keyboard focus to the trigger on dismissal and to the stage after a successful selection.
2. Use a panel with a card radius, padding and room for the options to wrap. In the floating layout, keep the panel inside the available space and place it above or below the bar as space permits. Put the same options in the compact phone sheet.
3. Add a **Zoom** action with zoom out, zoom in, current magnification and reset to Fit. Reset to Fit here resets the local zoom and pan. The Picture → Scale setting continues to control the stream. Apply button zoom around the centre of the visible picture and trackpad pinch around its location on the stage. Clamp to the picture using the existing zoom geometry. Return to the full overview after a display or layout change.
4. Handle browser trackpad pinch events over the stage. Browsers can report these as Control-modified wheel events, which also makes Control + wheel over the stage usable for zoom. Verify the gesture on real trackpads. Keep ordinary two-finger scrolling available to the remote desktop and keep page zoom available outside the stage. The toolbar controls are available with mouse, touch and keyboard. [MDN wheel event](https://developer.mozilla.org/en-US/docs/Web/API/Element/wheel_event)
5. While zoomed, pan when the mouse reaches the visible picture's edge band, following the existing touch interaction. Pan only along axes with more picture to reveal. Stop on pointer exit, blur, entering a control, opening a panel other than Zoom, reset or reaching the picture edge. In Control, recalculate the remote pointer from the current transform and retain its held-button state during a drag. In Watch, the same pan is local. Keep existing touchscreen zoom, pan and taps working.

## Sharper zoomed views

Start with a crop of the agent's existing captured frame, before downscaling and JPEG encoding. This can reduce the area encoded and transmitted across capture backends. Capture itself can still read the selected display or the combined desktop. Native region capture is a separate optimisation if measurements show capture or readback dominates. In All screens, cropping preserves the detail available in the composed image, including any per-display resampling already done for mixed DPI.

- In Fit, use the existing overview at 1×. When there is a pixel-density gain from zooming, request the visible rectangle in source coordinates with a bounded margin for small pans. The agent should encode enough pixels to fill the corresponding area on the viewer's screen, up to the available source detail. Keep explicit stream scale choices respected. Auto quality and the existing FPS and backpressure limits still apply.
- Keep one active picture stream. Switch between overview and crop using stream metadata and a keyframe. The browser maps the crop into the same full-display coordinate space and keeps the same local transform. While moving outside a crop, request the overview and use it for broader context. Coalesce rapid updates and request a new detailed crop once the viewport settles. Preserve responsive local pan while waiting. Any cached overview used during a transition must belong to the same display and layout. Show the current detail only after its keyframe is complete.
- Negotiate crop support between the browser and agent. A client that lacks support uses the existing whole-picture stream. Clear crop state on attach, display or capture-source changes, and Fit reset. On resize, recalculate the request against the new viewport. Identify the display and layout generation in requests and distinguish stream generations even when two crops have the same dimensions. Reuse the existing JPEG tile and acknowledgement paths.
- Measure full-display Fit, full-resolution whole-display streaming and zoomed crop on the same large source. Use fine text for the detail comparison and repeat with motion for bandwidth. Record capture time, encode time, bytes sent and the time from a settled pan to the first sharp frame. Vary JPEG quality independently of the crop so any gain from source resolution is visible.

## Security work

The new request crosses the authenticated desktop agent channel. Scope it to the attached viewer's existing session and selected capture source. Allow it in Watch and Control as a picture setting. Preserve the server and agent checks for remote input, consent and session ownership. Keep the viewport request separate from input and measure it in the selected view's source coordinates. The viewer and agent continue to map pointer movement, clicks and drags in the full selected display's coordinate system, including All screens.

Validate the request at the agent before allocating, copying or encoding: require bounded integer geometry and a current capture generation, intersect the margin with the selected view, and enforce pixel, request-rate and queue bounds. Ignore stale generation requests. Coalesce to the latest valid request and process changes under the existing pacing budget. A crop cannot select a different display or capture source, and moving it cannot inject input.

## Schema and routes

No database changes, migrations or new routes. The viewport phase extends the existing desktop WebSocket protocol and its shared TypeScript and Rust contracts. The agent supplies crop placement and generation metadata. The relay continues to forward video bytes without decoding them.

## Acceptance criteria

| ID  | Behaviour                                                                                                                                                                                                                                       | Test                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | The picker starts closed in every view, opens from Displays, marks the current choice, keeps All screens, sends the selected display, and closes on selection or Escape. At phone width and with long names, all controls sit inside the panel. | `desktop-parity.svelte.test.ts` and `desktop-full-screen.svelte.test.ts`, “V1 display picker opens on demand”                                           |
| V2  | Zoom controls and Fit reset work across desktop views, including Watch. A pinch-style wheel event zooms around its location with no remote wheel event. Normal scrolling and existing touch gestures still work.                                | `desktop-parity.svelte.test.ts`, `desktop-full-screen.svelte.test.ts` and `touch-gestures.test.ts`, “V2 viewer zoom”; real laptop trackpad check        |
| V3  | Mouse pan follows the edge band, stops on exit or reset and at the picture boundary, and preserves cursor mapping and held buttons during a Control drag. Watch sends no input.                                                                 | `zoom.test.ts` and `desktop-full-screen.svelte.test.ts`, “V3 pointer edge pan”                                                                          |
| V4  | A zoomed crop of a still, large source retains spatial detail that Fit discards. Its origin, pixels and damage are correct for one display and All screens. Returning to Fit restores the overview.                                             | Rust session tests `viewport_crop_preserves_source_detail` and `viewport_crop_maps_damage_and_restores_fit`; large-display text and motion measurements |
| V5  | Panning or changing display, layout, window or viewer keeps image placement and pointer mapping correct. An old or incomplete keyframe cannot be placed at a new origin. Older agents and viewers keep the whole-picture stream.                | `desktop-full-screen.svelte.test.ts`, “V5 crop transitions”; Rust session test `viewport_crop_resets_with_capture_generation`                           |
| V6  | Malformed, stale and oversized requests cannot allocate beyond the budget or affect the selected source. Rapid requests coalesce under backpressure. Crop requests work in Watch without granting input.                                        | Rust session tests `viewport_crop_bounds_and_coalesces_requests` and `viewport_crop_in_watch_keeps_input_disabled`                                      |

Check the tab, full screen, pop-out, phone and guest views in light and dark themes. Try the zoom and edge pan from a laptop on a large single monitor and in All screens. Compare Linux and Windows capture timings before pursuing backend-specific region capture.

## v0.5.6 Acceptance criteria

| ID  | Behaviour                                                                                                                             | Test                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V5  | When a quality refresh is incomplete, keep the last complete crop, request a full keyframe and wait for it before applying deltas.    | `desktop-parity.svelte.test.ts`, “V5 crop transitions recover an incomplete quality refresh”; Rust `viewport_crop_quality_change_resends_the_complete_picture` |
| V7  | The toolbar's settings, clipboard, keys and transfers close when the viewer clicks away.                                              | `desktop-parity.svelte.test.ts`, “V7 session panels close when the viewer clicks away”                                                                         |
| V8  | A reattach clears the old picture. The viewer asks for a keyframe and waits for a complete picture on an agent with viewport support. | `desktop-parity.svelte.test.ts`, “V8 a reconnect clears the previous picture”                                                                                  |

## As built

The toolbar and local zoom also work with earlier agents. When both sides advertise viewport support, Fit can use one cropped stream with a 15% margin. The viewer requests detail after 140 ms of stable geometry and the agent applies at most ten region changes per second, within the existing capture budget. It samples the selected capture frame directly into the bounded encode buffer. The browser retains the latest overview of the same view and places a detailed frame over it only after its keyframe arrives.

The zoom cap is 5×, the same as for touch. JPEG quality still depends on the Picture setting and Auto mode. Platform capture and compositing continue to read the full selected source. Native laptop gestures, live bandwidth measurements and backend timings still need a real-machine run.

### Edge panning in v0.5.6

Moving onto the stage after using the Zoom controls starts panning even while the Zoom panel is open. The pointer may also reach a pannable edge through a letterbox bar. The V3 browser test in `desktop-parity.svelte.test.ts` checks both conditions in full screen with a held pointer button and checks that pan stops on exit.

### Picture recovery in v0.5.6

The agent already resends every crop tile when Quality changes. The viewer validates keyframe coverage for agents with viewport support. It keeps the last complete crop through an incomplete refresh, skips deltas without a matching baseline and retries the existing keyframe request if the redraw stalls. A session attach starts with an empty view and asks the agent for a fresh overview. The shared toolbar panels dismiss on an outside pointer press.

If the session class grows further, move the frame assembly and recovery state into a dedicated module. Its inputs are the current view, stream metadata and received batches, and its output is a drawable frame or a keyframe request.
