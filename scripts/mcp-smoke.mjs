import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "smoke", version: "0.0.0" });
const transport = new StdioClientTransport({ command: "node", args: ["dist/server.js"] });

await client.connect(transport);
const { tools } = await client.listTools();
const names = tools.map((tool) => tool.name).sort();
const expected = [
  "delete_itinerary",
  "export_gpx",
  "generate_itinerary",
  "get_itinerary",
  "list_itineraries"
];

if (JSON.stringify(names) !== JSON.stringify(expected)) {
  console.error("Unexpected tool list:", names);
  process.exit(1);
}
console.log("MCP smoke OK:", names.join(", "));
await client.close();
