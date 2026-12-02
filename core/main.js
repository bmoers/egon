// Plain JavaScript on purpose: it must run on any Node to say which Node is needed,
// before the TypeScript core is loaded with type stripping (Node >= 22.18).
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  process.stderr.write(`egon: needs Node >= 22.18, found ${process.versions.node}\n`);
  process.exit(2);
}
// Ctrl-C ends the processes egon started and its lock and watch with it (core/shutdown.ts).
const { installShutdown } = await import('./shutdown.ts');
installShutdown();
const { main } = await import('./cli.ts');
process.exitCode = await main(process.argv.slice(2));
