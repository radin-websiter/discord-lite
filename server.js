
const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

const server = http.createServer((req, res) => {
  let urlPath;

  try {
    urlPath = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname
    );
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }

  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(
    __dirname,
    "public",
    safePath === "/" ? "index.html" : safePath
  );

  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".css": "text/css",
    ".js": "application/javascript",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml"
  };

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("File not found");
    }

    const contentType =
      contentTypes[path.extname(filePath).toLowerCase()] ||
      "application/octet-stream";

    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });

const history = [];
const channels = ["general", "minecraft", "ideas"];

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function onlineCount() {
  let count = 0;

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && client.isAlive) {
      count++;
    }
  }

  return count;
}

function updateOnline() {
  const count = onlineCount();

  for (const client of wss.clients) {
    send(client, {
      type: "online",
      count
    });
  }
}

// HEARTBEAT: check whether connections are alive
const heartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }

    client.isAlive = false;
    client.ping();
  }

  updateOnline();
}, 15000);

wss.on("close", () => {
  clearInterval(heartbeat);
});

wss.on("connection", ws => {
  ws.isAlive = true;
  ws.name = "Guest";
  ws.channel = "general";

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  send(ws, {
    type: "history",
    messages: history.filter(m => m.channel === ws.channel)
  });

  updateOnline();

  ws.on("message", raw => {
    let data;

    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (data.type === "name") {
      const name = String(data.name || "")
        .replace(/[<>]/g, "")
        .trim()
        .slice(0, 20);

      if (name) ws.name = name;

      send(ws, {
        type: "name",
        name: ws.name
      });
    }

    if (data.type === "join" && channels.includes(data.channel)) {
      ws.channel = data.channel;

      send(ws, {
        type: "history",
        messages: history.filter(m => m.channel === ws.channel)
      });
    }

    if (data.type === "message") {
      const text = String(data.text || "")
        .trim()
        .slice(0, 500);

      if (!text) return;

      const message = {
        name: ws.name,
        text,
        channel: ws.channel,
        time: new Date().toISOString()
      };

      history.push(message);

      if (history.length > 100) history.shift();

      for (const client of wss.clients) {
        if (client.channel === message.channel) {
          send(client, {
            type: "message",
            message
          });
        }
      }
    }
  });

  ws.on("close", updateOnline);
  ws.on("error", updateOnline);
});

const PORT = process.env.PORT || 8080;

server.listen(PORT, "0.0.0.0", () => {
  console.log("Discord Lite is running!");
  console.log("Port:", PORT);
});
