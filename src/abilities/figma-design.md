---
title: bring a design from Figma into code
words: figma design import mockup frame prototype handoff tokens
when: \bfigma\b|\bdesign (?:file|handoff)\b
---
Best: Figma's own connector (search_tools "figma"): it gives the chosen frame with sizes, colours and pictures. The user signs in.
Else by its interface: the user makes a personal access token with reading only (Figma, Settings, Security) and puts it into the environment as FIGMA_TOKEN; never into a file or the chat. From a link figma.com/design/KEY/name?node-id=12-34: GET https://api.figma.com/v1/files/KEY/nodes?ids=12:34 (the - becomes :), header X-Figma-Token. Pictures: /v1/images/KEY?ids=12:34&format=png&scale=2 gives addresses; fills: /v1/files/KEY/images. It has a limit for each minute: save the answer once as figma.json and work from that.
Without token: the user exports the frame as PNG at 2x and SVG icons; work from the picture.
Reading the nodes: layoutMode HORIZONTAL or VERTICAL is flex, itemSpacing the gap, padding*, primaryAxisAlignItems justify-content, counterAxisAlignItems align-items, layoutSizing FILL is flex 1, HUG is auto, absoluteBoundingBox the size; fills colours from 0 to 1; style has fontFamily, fontSize, fontWeight, lineHeightPx, letterSpacing; effects are shadows; COMPONENT and INSTANCE become one component with its variants.
First collect colours, text sizes, gaps and radii into CSS variables (or the theme that the project has), then components, then pages. Do not copy fixed widths: a frame of 1440 is one width of many; the phone frame is the second.
Words, pictures and hidden layers (visible false) as in the file; states that are missing (hover, error, empty, loading) fill in the same style and name them.
Check: own screenshot at the same width as the exported frame, both side by side: places within 4 px, same fonts and colours; then 375 px wide without sideways scrolling.
