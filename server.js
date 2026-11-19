const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

const server = http.createServer((req, res) => {
  fs.readFile(path.join(__dirname, "public/index.html"), (err, data) => {
    if (err) {
      res.writeHead(500);
      return res.end("Server error");
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8"
    });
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
  return wss.clients.size;
}

function updateOnline() {
  for (const client of wss.clients) {
    send(client, { type: "online", count: onlineCount() });
  }
}

wss.on("connection", ws => {
  ws.name = "Guest";
  ws.channel = "general";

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

      send(ws, { type: "name", name: ws.name });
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
});

const PORT = process.env.PORT || 8081;

server.listen(PORT, "0.0.0.0", () => {
  console.log("Discord Lite is running!");
  console.log("Port:", PORT);
});

