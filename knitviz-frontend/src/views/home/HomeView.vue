<script setup lang="ts">
import { Button } from "@/components/ui/button";
import { ROUTE_PATHS } from "@/constants/routes";
</script>

<template>
  <main>
    <div>
      <!-- <h1>KnitViz</h1> -->
      <h2 class="text-xl">Visualize your knitting patterns in 3D!</h2>
      <Button @click="$router.push(ROUTE_PATHS.VIZ)">Start Visualizing</Button>
      <div>
        A few words of caution: this is an early prototype, and the 3D visualization is still a work in progress.
        <ul class="list-disc pl-10">
          <li>It is not yet optimized for performance, so it may be slow on large patterns.</li>
          <li>It is not yet fully tested, so there may be bugs.</li>
          <li>You may need to reload after running one simulation/run.</li>
        </ul>
        >Start anyways? <Button @click="$router.push(ROUTE_PATHS.VIZ)">Yes</Button>
      </div>
    </div>
  </main>
</template>
<style lang="css" scoped>
main {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* height: 100vh; */
}
h1 {
  font-size: 2.5rem;
  margin-bottom: 1rem;
}
</style>
