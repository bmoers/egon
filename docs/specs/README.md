# Specs

What the system does today, one spec per capability. egon writes this list whenever it
changes a spec; change the specs, never this list.

## design

- [build-and-review](design/build-and-review/spec.md): An FR with `design: true` has screens in the repository that a person confirmed. egon builds such an FR from the design system and those screens, and its review sees, side by side, how each screen should look and how the build made it. This is for the person who merged the screens: what they checked as images is what the review holds the build to.
- [system-and-screens](design/system-and-screens/spec.md): How a screen looks is in no sentence of an FR. A project with a UI keeps that measure in its repository: a design system and, for each FR with a UI, its screens, as HTML and CSS with images rendered from them. A person makes both with Claude in `/egon:design`, checks the images, and a person merges them; the builds and reviews that follow read nothing but the repository.
