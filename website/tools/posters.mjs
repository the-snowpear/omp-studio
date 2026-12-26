// Re-records bilingual, themed website and README screenshots via the unified
// root script (scripts/readme-shots.mjs). Keeps `node tools/posters.mjs [routes...]`
// working as a convenience alias.
//   npm --prefix website run posters
//   node tools/posters.mjs workbench home
import { parseCliArgs, runReadmeShots, usage } from "../../scripts/readme-shots.mjs";

const options = parseCliArgs(process.argv.slice(2));
if (options.help) {
  console.log(usage());
} else {
  await runReadmeShots(options);
}
