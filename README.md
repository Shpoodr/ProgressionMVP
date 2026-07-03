# Progression Forge

A local-first browser tool for game designers to define and simulate game progression / economy systems.

> Scaffolding stage — this is an empty, runnable skeleton. Real logic lands in later chunks.

## Stack

- [Vite](https://vite.dev/) + [React](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/) (strict mode)
- [Tailwind CSS](https://tailwindcss.com/) for styling
- [Vitest](https://vitest.dev/) for testing
- [Zustand](https://zustand.docs.pmnd.rs/) for state (stubbed) and [Recharts](https://recharts.org/) for charts (stubbed)

## Commands

```bash
npm install     # install dependencies
npm run dev     # start the dev server
npm run build   # type-check and build for production
npm run test    # run the test suite
```

## Layout

```
src/
  model/      # data model interfaces (chunk 1)
  engine/     # simulation engine (chunk 2)
  examples/   # worked example configs (chunk 1)
  state/      # app state store (later chunks)
  ui/         # UI panels
  App.tsx     # three-panel app shell
  main.tsx    # entry point
```
