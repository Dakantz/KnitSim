# KnitSim

KnitSim offers an integrated code and knitting simulation to exploratively design patterns and knitting pieces, while allowing the users to simulate the fabric stresses right in the web browser using WebGPU!

![beanie](figures/tube_big.png)


Demo here: [KnitSim on Dakantz](https://knitsim.dakantz.at)

## Installation

Local installation (frontend only):

```sh
cd knitviz-frontend
npm install
npm run dev
```

Frontend together with the KnitSim backend API (needs Node.js 20+ and [uv](https://docs.astral.sh/uv/)):

```sh
cp .env.example .env   # set your OpenAI / local / remote endpoint(s) and model names
./dev.sh               # starts knitviz-backend (:8090) and knitviz-frontend (:5173); Ctrl-C stops both
```

Then open `http://localhost:5173`.

Docker build:

```sh 
cd knitviz-frontend
docker build . -t knitviz-frontend
docker run -it -p 16001:80 knitviz-frontend
```
