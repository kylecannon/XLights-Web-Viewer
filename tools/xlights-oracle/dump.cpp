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
// An Image or Label model also gets "draws": what its DisplayModelOnWindow
// draws in the house preview (no colour, allowSelected false), run through a
// recording graphics context built on xLights' own test double
// (tests/unit/core/test_modelcore_fakegfx.h). Per draw call, in the order the
// preview runs them: the program it went into ("solid" or "transparent"),
// the call ("texture" with the colour it passed, or "lines"), and each vertex
// as [x, y, z, u, v], x, y, z through the matrices the call was made under
// as xlMetalGraphicsContext applies them (rotations by angle * 3.14159 /
// 180) with no camera, so world positions, u and v as given. An Image whose
// picture is in the container (an absolute path under /layouts, the
// mounted fixture folder) draws it; any other draws its red box and cross.

#include <array>
#include <cstdio>
#include <map>
#include <set>
#include <string>
#include <vector>

#include <pugixml.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>

#include "models/BoxedScreenLocation.h"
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

// Texture vertices, kept.
struct TextureVertices : xlVertexTextureAccumulator {
    std::vector<std::array<float, 5>> v;
    void AddVertex(float x, float y, float z, float tx, float ty) override { v.push_back({ x, y, z, tx, ty }); }
    uint32_t getCount() override { return (uint32_t)v.size(); }
};

// The fake context with xlMetalGraphicsContext's matrix stack
// (xlMetalGraphicsContext.mm:1820-1913), writing each texture and line draw
// as JSON.
struct DrawRecorder : fakegfx::FakeContext {
    glm::mat4 view{ 1.0f };
    glm::mat4 model{ 1.0f };
    std::vector<glm::mat4> stack;
    std::string program;
    std::vector<std::string> draws;

    xlVertexTextureAccumulator* createVertexTextureAccumulator() override { return new TextureVertices(); }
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

    std::string Vertex(float x, float y, float z, float u, float v) const {
        const glm::vec4 p = view * model * glm::vec4(x, y, z, 1.0f);
        return "[" + Num(p.x) + ", " + Num(p.y) + ", " + Num(p.z) + ", " + Num(u) + ", " + Num(v) + "]";
    }
    void Draw(const std::string& call, const std::string& extra, const std::vector<std::string>& verts) {
        std::string d = "{\"program\": " + Json(program) + ", \"call\": " + Json(call) + extra + ", \"verts\": [";
        for (size_t i = 0; i < verts.size(); ++i) d += (i == 0 ? "" : ", ") + verts[i];
        draws.push_back(d + "]}");
    }
    std::vector<std::string> Textured(xlVertexTextureAccumulator* va, int start, int count) const {
        std::vector<std::string> out;
        const auto& v = static_cast<TextureVertices*>(va)->v;
        const size_t end = count < 0 ? v.size() : std::min(v.size(), (size_t)(start + count));
        for (size_t i = start; i < end; ++i) out.push_back(Vertex(v[i][0], v[i][1], v[i][2], v[i][3], v[i][4]));
        return out;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture*, const xlColor& c, int start, int count) override {
        Draw("texture", ", \"colour\": [" + std::to_string(c.red) + ", " + std::to_string(c.green) + ", " + std::to_string(c.blue) + ", " +
                            std::to_string(c.alpha) + "]",
             Textured(va, start, count));
        return this;
    }
    xlGraphicsContext* drawTexture(xlVertexTextureAccumulator* va, xlTexture*, int brightness, uint8_t alpha, int start, int count) override {
        Draw("texture", ", \"brightness\": " + std::to_string(brightness) + ", \"alpha\": " + std::to_string(alpha), Textured(va, start, count));
        return this;
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* vac, int start, int count) override {
        std::vector<std::string> out;
        const auto& v = static_cast<fakegfx::RecCVA*>(vac)->v;
        const size_t end = count < 0 ? v.size() : std::min(v.size(), (size_t)(start + count));
        for (size_t i = start; i < end; ++i) out.push_back(Vertex(v[i].x, v[i].y, v[i].z, 0.0f, 0.0f));
        const xlColor c = end > (size_t)start ? v[start].c : xlColor();
        Draw("lines",
             ", \"colour\": [" + std::to_string(c.red) + ", " + std::to_string(c.green) + ", " + std::to_string(c.blue) + ", " + std::to_string(c.alpha) + "]",
             out);
        return this;
    }
};

// What the house preview draws for m (ModelPreview::Render: no colour,
// allowSelected false), as "draws" JSON.
std::string Draws(Model* m, bool is3d) {
    fakegfx::FakePreview preview(1000, 1000, is3d);
    DrawRecorder rec;
    m->DisplayModelOnWindow(&preview, &rec, preview.solid.get(), preview.transparent.get(), is3d, nullptr, false);
    rec.program = "solid";
    preview.solid->runSteps(&rec);
    rec.program = "transparent";
    preview.transparent->runSteps(&rec);
    std::string out = "[";
    for (size_t i = 0; i < rec.draws.size(); ++i) out += (i == 0 ? "\n        " : ",\n        ") + rec.draws[i];
    return out + (rec.draws.empty() ? "]" : "\n      ]");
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
