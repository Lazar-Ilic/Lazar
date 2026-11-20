#include <iostream>
#include <vector>
#include <algorithm>
#include <queue>

using namespace std;

// ---------------------------------------------------------
// 1. Hopcroft-Karp Algorithm for Maximum Bipartite Matching
// ---------------------------------------------------------
struct HopcroftKarp {
    int n;
    vector<vector<int>> adj;
    vector<int> pairU, pairV, dist;
    const int INF = 1e9;

    HopcroftKarp(int n) : n(n), adj(n + 1), pairU(n + 1, 0), pairV(n + 1, 0), dist(n + 1, 0) {}

    void addEdge(int u, int v) {
        adj[u].push_back(v);
    }

    bool bfs() {
        queue<int> q;
        for (int u = 1; u <= n; u++) {
            if (pairU[u] == 0) {
                dist[u] = 0;
                q.push(u);
            } else {
                dist[u] = INF;
            }
        }
        dist[0] = INF;
        while (!q.empty()) {
            int u = q.front();
            q.pop();
            if (dist[u] < dist[0]) {
                for (int v : adj[u]) {
                    if (dist[pairV[v]] == INF) {
                        dist[pairV[v]] = dist[u] + 1;
                        q.push(pairV[v]);
                    }
                }
            }
        }
        return (dist[0] != INF);
    }

    bool dfs(int u) {
        if (u != 0) {
            for (int v : adj[u]) {
                if (dist[pairV[v]] == dist[u] + 1) {
                    if (dfs(pairV[v])) {
                        pairV[v] = u;
                        pairU[u] = v;
                        return true;
                    }
                }
            }
            dist[u] = INF;
            return false;
        }
        return true;
    }

    int maxMatching() {
        int result = 0;
        fill(pairU.begin(), pairU.end(), 0);
        fill(pairV.begin(), pairV.end(), 0);
        while (bfs()) {
            for (int u = 1; u <= n; u++) {
                if (pairU[u] == 0 && dfs(u)) {
                    result++;
                }
            }
        }
        return result;
    }
};

// ---------------------------------------------------------
// 2. Brent's Algorithm to Compute f(a,b)
// ---------------------------------------------------------
int get_f(long long a, long long b, long long p) {
    // 128-bit integer guarantees no overflow for large primes during modulo
    auto T = [a, b, p](long long x) -> long long {
        unsigned __int128 x_128 = x;
        return (long long)((x_128 * x_128 + (unsigned __int128)a * x_128 + b) % p);
    };

    long long tortoise = 0;
    long long hare = T(0);
    int power = 1;
    int lam = 1;

    // Find cycle length (\lambda)
    while (tortoise != hare) {
        if (power == lam) {
            tortoise = hare;
            power *= 2;
            lam = 0;
        }
        hare = T(hare);
        lam++;
    }

    // Find pre-period length (\mu)
    tortoise = 0;
    hare = 0;
    for (int i = 0; i < lam; i++) hare = T(hare);

    int mu = 0;
    while (tortoise != hare) {
        tortoise = T(tortoise);
        hare = T(hare);
        mu++;
    }

    return mu + lam; 
}

// ---------------------------------------------------------
// 3. Main Solver
// ---------------------------------------------------------
int main() {
    // Fast I/O
    ios_base::sync_with_stdio(false);
    cin.tie(NULL);

    long long n, p;
    cout << "Enter n (number of heroes/villains): " << endl;
    if (!(cin >> n)) return 0;
    
    cout << "Enter prime p: " << endl;
    if (!(cin >> p)) return 0;

    vector<vector<int>> grid(n + 1, vector<int>(n + 1));
    vector<int> unique_weights;
    unique_weights.reserve(n * n);

    cout << "\nComputing f(a,b) for all pairs... (This might take a moment for large n)\n";

    // OpenMP PRAGMA: If compiled with -fopenmp, this divides the grid generation across CPU threads.
    #pragma omp parallel for collapse(2)
    for (int i = 1; i <= n; i++) {
        for (int j = 1; j <= n; j++) {
            grid[i][j] = get_f(i, j, p);
        }
    }

    // Collect and sort unique weights for binary search
    for (int i = 1; i <= n; i++) {
        for (int j = 1; j <= n; j++) {
            unique_weights.push_back(grid[i][j]);
        }
    }

    sort(unique_weights.begin(), unique_weights.end());
    unique_weights.erase(unique(unique_weights.begin(), unique_weights.end()), unique_weights.end());

    cout << "Binary searching for the maximum minimum pairing...\n";

    int low = 0;
    int high = unique_weights.size() - 1;
    int best_min_val = -1;

    // Binary search over the sorted unique f(a,b) outcomes
    while (low <= high) {
        int mid = low + (high - low) / 2;
        int W = unique_weights[mid];

        HopcroftKarp hk(n);

        // Build a graph containing ONLY edges where f(a,b) >= W
        for (int i = 1; i <= n; i++) {
            for (int j = 1; j <= n; j++) {
                if (grid[i][j] >= W) {
                    hk.addEdge(i, j); 
                }
            }
        }

        if (hk.maxMatching() == n) { 
            best_min_val = W;
            low = mid + 1; // It's possible to find a perfect match, try a stricter lower-bound
        } else {
            high = mid - 1; // It's impossible to match everyone at this minimum, lower the bar
        }
    }

    cout << "\n====================================\n";
    cout << "Maximal Hero-Villain Value: " << best_min_val << "\n";
    cout << "====================================\n";

    return 0;
}