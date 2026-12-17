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
// channel, its centre (GetHcenterPos, GetVcenterPos, GetDcenterPos after
// PrepareToDraw, never flattened: what ModelPreview::Render sorts the models
// on every frame) and, per node in node order, the node's 0-based start channel and
// each coord as [x, y, z, bufX, bufY]. x, y, z are world positions as
// Model::DisplayModelOnWindow draws them (Model.cpp:3459): the node's
// screenX/Y/Z through the model's screen-location matrix after
// PrepareToDraw(is_3d, false), flattened to z = 0 in 2D. Boxed models draw
// with BoxedScreenLocation::ApplyModelViewMatrices, whose matrix is
// GetModelViewMatrix(is_3d); the other locations draw with the matrix their
// TranslatePoint applies. is_3d is the layout's LayoutMode3D setting
// (TabSequence.cpp:682).
//
// Draw calls are recorded through one graphics context (RecordingContext),
// built on xLights' own test double (tests/unit/core/test_modelcore_fakegfx.h)
// with xlMetalGraphicsContext's matrix stack: each vertex's x, y, z go
// through the matrices the call was made under, as xlMetalGraphicsContext
// applies them (rotations by angle * 3.14159 / 180), with no camera, so
// world positions.
//
// An Image or Label model also gets "draws": what its DisplayModelOnWindow
// draws in the house preview (no colour, allowSelected false). Per draw call,
// in the order the preview runs them: the program it went into ("solid" or
// "transparent"), the call ("texture" with the colour it passed, or "lines"),
// and each vertex as [x, y, z, u, v], u and v as given. An Image whose
// picture is in the container (an absolute path under /layouts, the
// mounted fixture folder) draws it; any other draws its red box and cross.
//
// Then the view objects (sorted by name, as ViewObjectManager keeps them and
// ModelPreview::Render draws them): name, DisplayAs as written, whether
// xLights draws it in this layout (ModelPreview::ShouldDrawViewObject: 3D-only
// objects only in 3D; controller objects are not dumped as drawn), and every
// draw call its Draw queues. Calls are listed per program ("solid" then
// "transparent", the solidViewObjectProgram and transparentViewObjectProgram
// ModelPreview::EndDrawing runs in 3D), in the order they run: lines as
// [x, y, z, r, g, b, a] per vertex, textures as [x, y, z, u, v] per vertex
// with the brightness and alpha passed to drawTexture and the size of the
// image the texture holds.

#include <array>
#include <cstdio>
#include <map>
#include <set>
#include <string>
#include <vector>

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

// The unpacked xLights tree, beside this file's /oracle in the container
// (the Dockerfile); its tests are not on the include path.
#include "../xlights/tests/unit/core/test_modelcore_fakegfx.h"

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

// One draw call, as the recording context saw it run.
struct Draw {
    std::string program; // "solid" or "transparent"
    std::string kind;    // "lines", "texture", "colorTexture", or the other primitive's name
    // World x, y, z, then u, v (textures) or r, g, b, a (lines) per vertex.
    std::vector<std::vector<float>> verts;
    int brightness = 0;
    int alpha = 0;
    xlColor colour; // colorTexture's
    int imageWidth = 0;
    int imageHeight = 0;
};

// Texture vertices, kept.
struct RecTexVA : xlVertexTextureAccumulator {
    std::vector<std::array<float, 5>> v;
    void AddVertex(float x, float y, float z, float tx, float ty) override { v.push_back({ x, y, z, tx, ty }); }
    uint32_t getCount() override { return (uint32_t)v.size(); }
};

struct SizedTexture : fakegfx::FakeTexture {
    int w = 0, h = 0;
};

// The fake context with xlMetalGraphicsContext's matrix stack
// (xlMetalGraphicsContext.mm:1820-1913), recording what each draw call draws
// into draws, tagged with program.
struct RecordingContext : fakegfx::FakeContext {
    glm::mat4 view{ 1.0f };
    glm::mat4 model{ 1.0f };
    std::vector<glm::mat4> stack;
    std::string program;
    std::vector<Draw> draws;

    xlVertexTextureAccumulator* createVertexTextureAccumulator() override { return new RecTexVA(); }
    xlTexture* createTexture(const xlImage& image, const std::string&, bool) override {
        auto* t = new SizedTexture();
        t->w = image.GetWidth();
        t->h = image.GetHeight();
        return t;
    }
    xlGraphicsContext* PushMatrix() override {
        stack.push_back(view);
        stack.push_back(model);
        return this;
    }
    xlGraphicsContext* PopMatrix() override {
        if (stack.size() >= 2) {
            model = stack.back();
            stack.pop_back();
            view = stack.back();
            stack.pop_back();
        }
        return this;
    }
    xlGraphicsContext* Translate(float x, float y, float z) override {
        model = glm::translate(model, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* Rotate(float angle, float x, float y, float z) override {
        model = glm::rotate(model, angle * 3.14159f / 180.0f, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* Scale(float x, float y, float z) override {
        model = glm::scale(model, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* ApplyMatrix(const glm::mat4& m) override {
        model = model * m;
        return this;
    }
    xlGraphicsContext* ScaleViewMatrix(float x, float y, float z) override {
        view = glm::scale(view, glm::vec3(x, y, z));
        return this;
    }
    xlGraphicsContext* TranslateViewMatrix(float x, float y, float z) override {
        view = glm::translate(view, glm::vec3(x, y, z));
        return this;
    }

    // A vertex through the current matrices, then its other values.
    std::vector<float> Vertex(float x, float y, float z, std::initializer_list<float> rest) const {
        const glm::vec4 p = view * model * glm::vec4(x, y, z, 1.0f);
        std::vector<float> out{ p.x, p.y, p.z };
        out.insert(out.end(), rest);
        return out;
    }
    Draw& Add(const std::string& kind) {
        draws.push_back(Draw{ program, kind });
        return draws.back();
    }
    static int Count(uint32_t avail, int s, int c) { return c < 0 ? (int)avail - s : c; }
    // Metal's drawTexture draws the whole accumulator whatever start and count
    // say (xlMetalGraphicsContext.mm:1726, :1759).
    void Textured(Draw& d, xlVertexTextureAccumulator* va) const {
        for (const auto& e : static_cast<RecTexVA*>(va)->v) d.verts.push_back(Vertex(e[0], e[1], e[2], { e[3], e[4] }));
    }

    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture*, const xlColor& c, int, int) override {
        Draw& d = Add("colorTexture");
        d.colour = c;
        Textured(d, va);
        return this;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture* t, int brightness, uint8_t alpha, int, int) override {
        Draw& d = Add("texture");
        d.brightness = brightness;
        d.alpha = alpha;
        if (auto* st = dynamic_cast<SizedTexture*>(t)) {
            d.imageWidth = st->w;
            d.imageHeight = st->h;
        }
        Textured(d, va);
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexAccumulator* v, const xlColor& col, int s, int c) override {
        auto* r = static_cast<fakegfx::RecVA*>(v);
        Draw& d = Add("lines");
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            d.verts.push_back(Vertex(r->v[i].x, r->v[i].y, r->v[i].z, { (float)col.red, (float)col.green, (float)col.blue, (float)col.alpha }));
        }
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* v, int s, int c) override {
        auto* r = static_cast<fakegfx::RecCVA*>(v);
        Draw& d = Add("lines");
        for (int i = s; i < s + Count(v->getCount(), s, c); ++i) {
            const auto& e = r->v[i];
            d.verts.push_back(Vertex(e.x, e.y, e.z, { (float)e.c.red, (float)e.c.green, (float)e.c.blue, (float)e.c.alpha }));
        }
        return this;
    }
    xlGraphicsContext* drawLineStrip(xlVertexColorAccumulator*, int, int) override { Add("lineStrip"); return this; }
    xlGraphicsContext* drawTriangles(xlVertexColorAccumulator*, int, int) override { Add("triangles"); return this; }
    xlGraphicsContext* drawTriangles(xlVertexAccumulator*, const xlColor&, int, int) override { Add("triangles"); return this; }
    xlGraphicsContext* drawMeshSolids(xlMesh*, int, bool) override { Add("meshSolids"); return this; }
    xlGraphicsContext* drawMeshTransparents(xlMesh*, int) override { Add("meshTransparents"); return this; }
    xlGraphicsContext* drawMeshWireframe(xlMesh*, int) override { Add("meshWireframe"); return this; }
};

std::string ColourJson(int r, int g, int b, int a) {
    return "[" + std::to_string(r) + ", " + std::to_string(g) + ", " + std::to_string(b) + ", " + std::to_string(a) + "]";
}

// What the house preview draws for m (ModelPreview::Render: no colour,
// allowSelected false), as "draws" JSON: each call with its program, a
// texture's colour or brightness and alpha, the first vertex's colour for
// lines, and each vertex as [x, y, z, u, v] (u, v 0 for lines).
std::string Draws(Model* m, bool is3d) {
    fakegfx::FakePreview preview(1000, 1000, is3d);
    RecordingContext rec;
    m->DisplayModelOnWindow(&preview, &rec, preview.solid.get(), preview.transparent.get(), is3d, nullptr, false);
    rec.program = "solid";
    preview.solid->runSteps(&rec);
    rec.program = "transparent";
    preview.transparent->runSteps(&rec);
    std::string out = "[";
    for (size_t i = 0; i < rec.draws.size(); ++i) {
        const Draw& d = rec.draws[i];
        const bool lines = d.kind == "lines";
        std::string extra;
        if (d.kind == "colorTexture") {
            extra = ", \"colour\": " + ColourJson(d.colour.red, d.colour.green, d.colour.blue, d.colour.alpha);
        } else if (d.kind == "texture") {
            extra = ", \"brightness\": " + std::to_string(d.brightness) + ", \"alpha\": " + std::to_string(d.alpha);
        } else if (lines) {
            const auto& v = d.verts;
            extra = ", \"colour\": " + (v.empty() ? ColourJson(0, 0, 0, 255) : ColourJson((int)v[0][3], (int)v[0][4], (int)v[0][5], (int)v[0][6]));
        }
        const std::string call = d.kind == "colorTexture" ? "texture" : d.kind;
        out += (i == 0 ? "\n        " : ",\n        ");
        out += "{\"program\": " + Json(d.program) + ", \"call\": " + Json(call) + extra + ", \"verts\": [";
        for (size_t k = 0; k < d.verts.size(); ++k) {
            const auto& v = d.verts[k];
            const float u = lines || v.size() < 5 ? 0.0f : v[3];
            const float w = lines || v.size() < 5 ? 0.0f : v[4];
            out += (k == 0 ? "[" : ", [") + Num(v[0]) + ", " + Num(v[1]) + ", " + Num(v[2]) + ", " + Num(u) + ", " + Num(w) + "]";
        }
        out += "]}";
    }
    return out + (rec.draws.empty() ? "]" : "\n      ]");
}

// A view object's draws in one program, as "solid" or "transparent" JSON.
std::string DrawsJson(const std::vector<Draw>& all, const std::string& program) {
    std::vector<const Draw*> draws;
    for (const Draw& d : all) {
        if (d.program == program) draws.push_back(&d);
    }
    std::string out = "[";
    for (size_t i = 0; i < draws.size(); ++i) {
        const Draw& d = *draws[i];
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
               ", \"startChannel\": " + std::to_string(m->GetFirstChannel()) +
               ", \"centre\": [" + Num(m->GetHcenterPos()) + ", " + Num(m->GetVcenterPos()) + ", " + Num(m->GetDcenterPos()) + "]" +
               ", \"nodes\": [";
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
        out += m->GetNodeCount() == 0 ? "]" : "\n    ]";
        if (m->GetDisplayAs() == DisplayAsType::Image || m->GetDisplayAs() == DisplayAsType::Label) {
            out += ",\n     \"draws\": " + Draws(m, is3d);
        }
        out += "}";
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
        RecordingContext ctx;
        if (drawn) {
            std::unique_ptr<xlGraphicsProgram> solid(new xlGraphicsProgram(new fakegfx::RecCVA()));
            std::unique_ptr<xlGraphicsProgram> transparent(new xlGraphicsProgram(new fakegfx::RecCVA()));
            vo->Draw(&preview, &ctx, solid.get(), transparent.get(), false);
            ctx.program = "solid";
            solid->runSteps(&ctx);
            ctx.program = "transparent";
            transparent->runSteps(&ctx);
        }
        out += firstObject ? "\n" : ",\n";
        firstObject = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(vo->GetDisplayAsString()) +
               ", \"active\": " + (vo->IsActive() ? "true" : "false") + ", \"drawn\": " + (drawn ? "true" : "false") +
               ",\n      \"solid\": " + DrawsJson(ctx.draws, "solid") + ",\n      \"transparent\": " + DrawsJson(ctx.draws, "transparent") + "}";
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
