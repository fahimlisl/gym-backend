import { StreamClient } from "@stream-io/node-sdk";

const key = process.env.STREAM_API_KEY;
const secret = process.env.STREAM_API_SECRET;

if (!key || !secret) {
  console.error("Missing Stream credentials");
  process.exit(1);
}

const client = new StreamClient(key, secret, {
  timeout: 30000,
});

const name = "online_pt";

async function main() {
  try {
    const current = await client.video.getCallType({ name });

    // Use only roles already supported by this call type.
    const grants = Object.fromEntries(
      Object.keys(current.grants).map((role) => [role, []])
    );

    grants.call_member = ["read-call", "join-call", "send-audio", "send-video"];

    console.log("Updating permissions...");

    await client.video.updateCallType({
      name,
      grants,
    });

    const updated = await client.video.getCallType({ name });

    console.log("UPDATED STREAM GRANTS:");
    console.log(JSON.stringify(updated.grants, null, 2));
  } catch (error) {
    console.error("STREAM ERROR:", {
      message: error.message,
      code: error.apiError?.code,
      apiMessage: error.apiError?.message,
      statusCode: error.metadata?.responseCode ?? error.apiError?.status_code,
    });

    process.exitCode = 1;
  }
}

main();
