// Loads an xlights_rgbeffects.xml with xLights' own ModelManager and prints,
// as JSON on stdout, where the house preview draws every light.
//
//   xlights_oracle_dump <xlights_rgbeffects.xml> <xLights commit> <layout sha256>
//                       [<networks sha256> <show folder>]
//
// The commit and the sha256 of the layout (and of the networks file) are
// copied into the JSON, so the test can tell a stale dump from a mismatch.
// With a show folder, its xlights_networks.xml is loaded first, as xLights
// loads a show (OutputManager::Load), so controller-relative start channels
// resolve.
//
// Per model (sorted by name, as ModelManager keeps them): name, DisplayAs as
// written in the file, the type xLights resolved it to, the 0-based start
// channel and, per node in node order, the node's 0-based start channel and
// each coord as [x, y, z, bufX, bufY]. x, y, z are world positions as
// Model::DisplayModelOnWindow draws them (Model.cpp:3459): the node's
// screenX/Y/Z through the model's screen-location matrix after
// PrepareToDraw(is_3d, false), flattened to z = 0 in 2D. Boxed models draw
// with BoxedScreenLocation::ApplyModelViewMatrices, whose matrix is
// GetModelViewMatrix(is_3d); the other locations draw with the matrix their
// TranslatePoint applies. is_3d is the layout's LayoutMode3D setting
// (TabSequence.cpp:682).
//
// Then the view objects (sorted by name, as ViewObjectManager keeps them and
// ModelPreview::Render draws them): name, DisplayAs as written, whether
// xLights draws it in this layout (ModelPreview::ShouldDrawViewObject: 3D-only
// objects only in 3D; controller objects are not dumped as drawn), and every
// draw call its Draw queues, run through a recording graphics context modelled
// on xLights' tests/unit/core/test_modelcore_fakegfx.h. Calls are listed per
// program ("solid" then "transparent", the solidViewObjectProgram and
// transparentViewObjectProgram ModelPreview::EndDrawing runs in 3D), in the
// order they run: lines as [x, y, z, r, g, b, a] per vertex, textures as
// [x, y, z, u, v] per vertex with the brightness and alpha passed to
// drawTexture and the size of the image the texture holds.

#include <cstdio>
#include <map>
#include <set>
#include <string>

#include <pugixml.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>

#include <memory>
#include <vector>

#include "models/BoxedScreenLocation.h"
#include "models/ViewObject.h"
#include "models/ViewObjectManager.h"
#include "models/Model.h"
#include "models/ModelManager.h"
#include "models/Node.h"
#include "outputs/OutputManager.h"
#include "utils/FileUtils.h"

#include "/xlights/tests/unit/core/test_modelcore_fakegfx.h"

namespace {

// Where the Dockerfile unpacks the xLights commit; its resources/ holds the
// controller definitions (resources/controllers) a networks file refers to.
constexpr const char* XLIGHTS_RESOURCES = "/xlights/resources";

std::string Json(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += (char)c;
        } else if (c < 0x20) {
            char buf[8];
            snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
        } else {
            out += (char)c;
        }
    }
    return out + "\"";
}

std::string Num(float v) {
    if (v == 0.0f) v = 0.0f; // no "-0"
    char buf[32];
    snprintf(buf, sizeof(buf), "%.9g", (double)v);
    return buf;
}

// One draw call a view object queued, as the recording context saw it run.
struct Draw {
    std::string kind; // "lines", "texture", or the other primitive's name
    std::vector<std::vector<float>> verts;
    int brightness = 0;
    int alpha = 0;
    int imageWidth = 0;
    int imageHeight = 0;
};

struct RecTexVA : xlVertexTextureAccumulator {
    std::vector<std::vector<float>> v;
    void AddVertex(float x, float y, float z, float tx, float ty) override { v.push_back({ x, y, z, tx, ty }); }
    uint32_t getCount() override { return (uint32_t)v.size(); }
};

struct SizedTexture : fakegfx::FakeTexture {
    int w = 0, h = 0;
};

// fakegfx::FakeContext, recording what each draw call draws.
struct RecordingContext : fakegfx::FakeContext {
    std::vector<Draw>* out = nullptr;

    xlVertexTextureAccumulator* createVertexTextureAccumulator() override { return new RecTexVA(); }
    xlTexture* createTexture(const xlImage& image, const std::string&, bool) override {
        auto* t = new SizedTexture();
        t->w = image.GetWidth();
        t->h = image.GetHeight();
        return t;
    }

    static int Count(uint32_t avail, int s, int c) { return c < 0 ? (int)avail - s : c; }

    xlGraphicsContext* drawLines(xlVertexAccumulator* v, const xlColor& col, int s, int c) override {
        auto* r = static_cast<fakegfx::RecVA*>(v);
        Draw d{ "lines" };
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            d.verts.push_back({ r->v[i].x, r->v[i].y, r->v[i].z, (float)col.red, (float)col.green, (float)col.blue, (float)col.alpha });
        }
        out->push_back(d);
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* v, int s, int c) override {
        auto* r = static_cast<fakegfx::RecCVA*>(v);
        Draw d{ "lines" };
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            const auto& e = r->v[i];
            d.verts.push_back({ e.x, e.y, e.z, (float)e.c.red, (float)e.c.green, (float)e.c.blue, (float)e.c.alpha });
        }
        out->push_back(d);
        return this;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* v, xlTexture* t, int brightness, uint8_t alpha, int, int) override {
        // Metal's drawTexture draws the whole accumulator whatever start and count say.
        Draw d{ "texture" };
        d.verts = static_cast<RecTexVA*>(v)->v;
        d.brightness = brightness;
        d.alpha = alpha;
        if (auto* st = dynamic_cast<SizedTexture*>(t)) {
            d.imageWidth = st->w;
            d.imageHeight = st->h;
        }
        out->push_back(d);
        return this;
    }
    xlGraphicsContext* drawLineStrip(xlVertexColorAccumulator*, int, int) override { out->push_back(Draw{ "lineStrip" }); return this; }
    xlGraphicsContext* drawTriangles(xlVertexColorAccumulator*, int, int) override { out->push_back(Draw{ "triangles" }); return this; }
    xlGraphicsContext* drawTriangles(xlVertexAccumulator*, const xlColor&, int, int) override { out->push_back(Draw{ "triangles" }); return this; }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator*, xlTexture*, const xlColor&, int, int) override { out->push_back(Draw{ "colorTexture" }); return this; }
    xlGraphicsContext* drawMeshSolids(xlMesh*, int, bool) override { out->push_back(Draw{ "meshSolids" }); return this; }
    xlGraphicsContext* drawMeshTransparents(xlMesh*, int) override { out->push_back(Draw{ "meshTransparents" }); return this; }
    xlGraphicsContext* drawMeshWireframe(xlMesh*, int) override { out->push_back(Draw{ "meshWireframe" }); return this; }
};

std::string DrawsJson(const std::vector<Draw>& draws) {
    std::string out = "[";
    for (size_t i = 0; i < draws.size(); ++i) {
        const Draw& d = draws[i];
        out += (i == 0 ? "\n" : ",\n");
        out += "        {\"kind\": " + Json(d.kind);
        if (d.kind == "texture") {
            out += ", \"brightness\": " + std::to_string(d.brightness) + ", \"alpha\": " + std::to_string(d.alpha) +
                   ", \"imageWidth\": " + std::to_string(d.imageWidth) + ", \"imageHeight\": " + std::to_string(d.imageHeight);
        }
        out += ", \"verts\": [";
        for (size_t k = 0; k < d.verts.size(); ++k) {
            out += k == 0 ? "[" : ", [";
            for (size_t c = 0; c < d.verts[k].size(); ++c) {
                out += (c == 0 ? "" : ", ") + Num(d.verts[k][c]);
            }
            out += "]";
        }
        out += "]}";
    }
    return out + (draws.empty() ? "]" : "\n      ]");
}

} // namespace

int main(int argc, char** argv) {
    if (argc != 4 && argc != 6) {
        fprintf(stderr,
                "usage: %s <xlights_rgbeffects.xml> <xLights commit> <layout sha256> "
                "[<networks sha256> <show folder>]\n",
                argv[0]);
        return 2;
    }
    const std::string networksSha = argc == 6 ? argv[4] : "";
    // xLights logs through spdlog's default logger, which writes to stdout
    // (stdout is the JSON), and through named loggers it expects the app to
    // register: loading an Ethernet controller pings it on a thread that logs
    // to "curl", and a missing logger is a null pointer there. All go to stderr.
    spdlog::set_default_logger(spdlog::stderr_logger_mt("oracle"));
    for (const char* name : { "curl", "job", "opengl", "render", "work" }) {
        spdlog::stderr_logger_mt(name);
    }
    FileUtils::SetResourcesDir(XLIGHTS_RESOURCES);
    pugi::xml_document doc;
    if (!doc.load_file(argv[1])) {
        fprintf(stderr, "cannot read %s\n", argv[1]);
        return 1;
    }
    pugi::xml_node root = doc.child("xrgb");
    const bool is3d = std::string(root.child("settings").child("LayoutMode3D").attribute("value").as_string("0")) == "1";

    std::map<std::string, std::string> displayAs;
    for (pugi::xml_node e : root.child("models").children("model")) {
        displayAs[e.attribute("name").as_string()] = e.attribute("DisplayAs").as_string();
    }

    OutputManager om;
    if (argc == 6 && !om.Load(argv[5])) {
        fprintf(stderr, "cannot load the xlights_networks.xml in %s\n", argv[5]);
        return 1;
    }
    ModelManager mm(&om);
    mm.LoadModels(root.child("models"), 1000, 1000);

    std::set<std::string> loaded;
    std::string out = "{\n  \"xlightsCommit\": " + Json(argv[2]) + ",\n  \"layoutSha256\": " + Json(argv[3]) +
                      ",\n  \"networksSha256\": " + Json(networksSha) + ",\n  \"is3d\": " + (is3d ? "true" : "false") +
                      ",\n  \"models\": [";
    bool firstModel = true;
    for (const auto& [name, m] : mm) {
        if (m == nullptr || m->GetDisplayAs() == DisplayAsType::ModelGroup) continue;
        loaded.insert(name);
        ModelScreenLocation& loc = m->GetModelScreenLocation();
        loc.PrepareToDraw(is3d, false);
        const auto* boxed = dynamic_cast<const BoxedScreenLocation*>(&loc);
        const glm::mat4 mv = boxed != nullptr ? boxed->GetModelViewMatrix(is3d) : glm::mat4(1.0f);

        out += firstModel ? "\n" : ",\n";
        firstModel = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(displayAs[name]) +
               ", \"type\": " + Json(m->GetDisplayAsString()) +
               ", \"active\": " + (m->IsActive() ? "true" : "false") +
               ", \"startChannel\": " + std::to_string(m->GetFirstChannel()) + ", \"nodes\": [";
        for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
            const auto* node = m->GetNode(n);
            out += n == 0 ? "\n" : ",\n";
            out += "      {\"ch\": " + std::to_string(m->NodeStartChannel(n)) + ", \"coords\": [";
            for (size_t c = 0; c < node->Coords.size(); ++c) {
                const auto& co = node->Coords[c];
                float x = co.screenX, y = co.screenY, z = co.screenZ;
                if (boxed != nullptr) {
                    const glm::vec4 v = mv * glm::vec4(x, y, z, 1.0f);
                    x = v.x;
                    y = v.y;
                    z = v.z;
                } else {
                    loc.TranslatePoint(x, y, z);
                }
                if (!is3d) z = 0.0f;
                out += (c == 0 ? "[" : ", [") + Num(x) + ", " + Num(y) + ", " + Num(z) + ", " +
                       std::to_string(co.bufX) + ", " + std::to_string(co.bufY) + "]";
            }
            out += "]}";
        }
        out += m->GetNodeCount() == 0 ? "]}" : "\n    ]}";
    }
    out += "\n  ],\n  \"viewObjects\": [";
    ViewObjectManager vom(nullptr);
    vom.LoadViewObjects(root.child("view_objects"));
    fakegfx::FakePreview preview(1000, 1000, is3d);
    bool firstObject = true;
    for (const auto& [name, vo] : vom) {
        if (vo == nullptr) continue;
        const bool isController = vo->GetDisplayAs() == DisplayAsType::Controller;
        // port of ModelPreview::ShouldDrawViewObject, less the controller test
        const bool drawn = !isController && (is3d || !vo->GetIs3dOnly());
        std::vector<Draw> solidDraws, transparentDraws;
        if (drawn) {
            RecordingContext ctx;
            std::unique_ptr<xlGraphicsProgram> solid(new xlGraphicsProgram(new fakegfx::RecCVA()));
            std::unique_ptr<xlGraphicsProgram> transparent(new xlGraphicsProgram(new fakegfx::RecCVA()));
            vo->Draw(&preview, &ctx, solid.get(), transparent.get(), false);
            ctx.out = &solidDraws;
            solid->runSteps(&ctx);
            ctx.out = &transparentDraws;
            transparent->runSteps(&ctx);
        }
        out += firstObject ? "\n" : ",\n";
        firstObject = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(vo->GetDisplayAsString()) +
               ", \"active\": " + (vo->IsActive() ? "true" : "false") + ", \"drawn\": " + (drawn ? "true" : "false") +
               ",\n      \"solid\": " + DrawsJson(solidDraws) + ",\n      \"transparent\": " + DrawsJson(transparentDraws) + "}";
    }
    out += "\n  ],\n  \"notLoaded\": [";
    bool firstMissing = true;
    for (const auto& [name, type] : displayAs) {
        if (loaded.count(name) != 0 || type == "ModelGroup") continue;
        out += (firstMissing ? "" : ", ") + Json(name);
        firstMissing = false;
    }
    out += "]\n}\n";
    fputs(out.c_str(), stdout);
    return 0;
}
